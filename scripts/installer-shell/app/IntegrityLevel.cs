using System.Runtime.InteropServices;

namespace ZhiYuan.Setup.Shell;

/// <summary>
/// Pure Win32 Mandatory Integrity Control (MIC) guard using advapi32.dll and
/// kernel32.dll. Zero external processes, zero %TEMP% writes, Smart App Control
/// (4551) safe, and non-admin per-user safe by passing LABEL_SECURITY_INFORMATION
/// (0x10) ALONE (never PROTECTED_SACL_SECURITY_INFORMATION / 0x40000000).
/// </summary>
internal static class IntegrityLevel
{
    private const uint TOKEN_QUERY = 0x0008;
    private const int TokenIntegrityLevel = 25;
    private const uint SECURITY_MANDATORY_MEDIUM_RID = 0x00002000;
    private const uint SDDL_REVISION_1 = 1;
    private const uint SE_FILE_OBJECT = 1;
    private const uint LABEL_SECURITY_INFORMATION = 0x00000010;
    private const int AclSizeInformation = 2;
    private const byte SYSTEM_MANDATORY_LABEL_ACE_TYPE = 0x11;
    private const byte INHERIT_ONLY_ACE = 0x08;
    private const int MinMandatoryLabelAceSize = 20;

    internal const string DirectoryMediumSddl = "S:(ML;OICI;NW;;;ME)";
    internal const string FileMediumSddl = "S:(ML;;NW;;;ME)";

    [StructLayout(LayoutKind.Sequential)]
    private struct ACL_SIZE_INFORMATION
    {
        public uint AceCount;
        public uint AclBytesInUse;
        public uint AclBytesFree;
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetTokenInformation(
        IntPtr tokenHandle,
        int tokenInformationClass,
        IntPtr tokenInformation,
        int tokenInformationLength,
        out int returnLength);

    [DllImport("advapi32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsValidSid(IntPtr pSid);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthorityCount(IntPtr pSid);

    [DllImport("advapi32.dll")]
    private static extern IntPtr GetSidSubAuthority(IntPtr pSid, uint nSubAuthority);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string stringSecurityDescriptor,
        uint stringSDRevision,
        out IntPtr securityDescriptor,
        IntPtr securityDescriptorSize);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetSecurityDescriptorSacl(
        IntPtr pSecurityDescriptor,
        [MarshalAs(UnmanagedType.Bool)] out bool lpbSaclPresent,
        out IntPtr pSacl,
        [MarshalAs(UnmanagedType.Bool)] out bool lpbSaclDefaulted);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint SetNamedSecurityInfoW(
        string pObjectName,
        uint objectType,
        uint securityInfo,
        IntPtr psidOwner,
        IntPtr psidGroup,
        IntPtr pDacl,
        IntPtr pSacl);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetNamedSecurityInfoW(
        string pObjectName,
        uint objectType,
        uint securityInfo,
        IntPtr ppsidOwner,
        IntPtr ppsidGroup,
        IntPtr ppDacl,
        out IntPtr ppSacl,
        out IntPtr ppSecurityDescriptor);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetAclInformation(
        IntPtr pAcl,
        out ACL_SIZE_INFORMATION pAclInformation,
        uint nAclInformationLength,
        int dwAclInformationClass);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetAce(IntPtr pAcl, uint dwAceIndex, out IntPtr pAce);

    public static void AssertAtLeastMediumProcessIntegrity()
    {
        if (!OperatingSystem.IsWindows()) return;

        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out var tokenHandle) || tokenHandle == IntPtr.Zero)
        {
            var err = Marshal.GetLastWin32Error();
            throw new EngineException(
                "无法校验安装程序权限级别，请将安装包复制到“下载”或桌面等普通文件夹后重试。",
                $"OpenProcessToken failed err={err}");
        }

        var buffer = IntPtr.Zero;
        try
        {
            GetTokenInformation(tokenHandle, TokenIntegrityLevel, IntPtr.Zero, 0, out var length);
            if (length < IntPtr.Size)
            {
                var err = Marshal.GetLastWin32Error();
                throw new EngineException(
                    "无法读取安装程序完整性级别信息，请将安装包复制到普通文件夹后重试。",
                    $"GetTokenInformation length={length} err={err}");
            }

            buffer = Marshal.AllocHGlobal(length);
            if (!GetTokenInformation(tokenHandle, TokenIntegrityLevel, buffer, length, out _))
            {
                var err = Marshal.GetLastWin32Error();
                throw new EngineException(
                    "无法获取安装程序完整性级别，请将安装包复制到普通文件夹后重试。",
                    $"GetTokenInformation failed err={err}");
            }

            // TOKEN_MANDATORY_LABEL.Label.Sid is at offset 0.
            var sid = Marshal.ReadIntPtr(buffer, 0);
            var rid = ReadIntegrityRid(sid, "token");
            if (rid < SECURITY_MANDATORY_MEDIUM_RID)
            {
                throw new EngineException(
                    "安装程序当前以受限（低完整性）权限运行，无法写入正常的应用文件。请将安装包复制到“下载”或桌面等普通文件夹后重新运行。",
                    $"low-process-integrity rid=0x{rid:X4}");
            }
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            CloseHandle(tokenHandle);
        }
    }

    public static void EnsureMediumIntegrityDirectory(string path)
    {
        if (!OperatingSystem.IsWindows()) return;
        ApplyMandatoryLabel(path, DirectoryMediumSddl);
        VerifyAtLeastMediumIntegrity(path);
    }

    public static void EnsureAndVerifyMediumIntegrityFile(string path)
    {
        if (!OperatingSystem.IsWindows()) return;
        ApplyMandatoryLabel(path, FileMediumSddl);
        VerifyAtLeastMediumIntegrity(path);
    }

    internal static void VerifyAtLeastMediumIntegrity(string path)
    {
        if (!OperatingSystem.IsWindows()) return;

        var sd = IntPtr.Zero;
        try
        {
            var status = GetNamedSecurityInfoW(
                path,
                SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION,
                IntPtr.Zero,
                IntPtr.Zero,
                IntPtr.Zero,
                out var pSacl,
                out sd);
            if (status != 0)
            {
                throw new EngineException(
                    "安装后的应用程序完整性级别校验失败（无法读取安全标签）。请改选普通安装目录或以正常用户权限重试安装。",
                    $"GetNamedSecurityInfoW failed status={status}");
            }

            // No SACL / no active mandatory label ACE means Windows evaluates effective integrity as default Medium (0x2000).
            if (pSacl == IntPtr.Zero) return;

            if (!GetAclInformation(
                    pSacl,
                    out var aclSize,
                    (uint)Marshal.SizeOf<ACL_SIZE_INFORMATION>(),
                    AclSizeInformation))
            {
                var err = Marshal.GetLastWin32Error();
                throw new EngineException(
                    "安装后的应用程序完整性级别校验失败（无法读取标签列表）。请改选普通安装目录或以正常用户权限重试安装。",
                    $"GetAclInformation failed err={err}");
            }

            for (uint i = 0; i < aclSize.AceCount; i++)
            {
                if (!GetAce(pSacl, i, out var pAce) || pAce == IntPtr.Zero)
                {
                    var err = Marshal.GetLastWin32Error();
                    throw new EngineException(
                        "安装后的应用程序完整性级别校验失败（无法解析标签项）。请改选普通安装目录或以正常用户权限重试安装。",
                        $"GetAce({i}) failed err={err}");
                }

                // SYSTEM_MANDATORY_LABEL_ACE: [0] AceType, [1] AceFlags, [2..3] AceSize, [4..7] Mask, [8..] SID.
                var aceType = Marshal.ReadByte(pAce, 0);
                var aceFlags = Marshal.ReadByte(pAce, 1);
                if (aceType != SYSTEM_MANDATORY_LABEL_ACE_TYPE) continue;
                if ((aceFlags & INHERIT_ONLY_ACE) != 0) continue;

                var aceSize = (ushort)Marshal.ReadInt16(pAce, 2);
                if (aceSize < MinMandatoryLabelAceSize)
                {
                    throw new EngineException(
                        "安装后的应用程序完整性级别校验失败（完整性标签结构异常）。请改选普通安装目录或以正常用户权限重试安装。",
                        $"Invalid mandatory ACE size={aceSize} at index={i}");
                }

                var rid = ReadIntegrityRid(IntPtr.Add(pAce, 8), $"ace[{i}]");
                if (rid < SECURITY_MANDATORY_MEDIUM_RID)
                {
                    throw new EngineException(
                        "安装后的应用程序完整性级别校验失败（低完整性标签会导致启动崩溃）。请改选普通安装目录或以正常用户权限重试安装。",
                        $"low-integrity rid=0x{rid:X4}");
                }
            }
        }
        finally
        {
            if (sd != IntPtr.Zero) LocalFree(sd);
        }
    }

    private static void ApplyMandatoryLabel(string path, string sddl)
    {
        var sd = IntPtr.Zero;
        try
        {
            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, out sd, IntPtr.Zero) || sd == IntPtr.Zero)
            {
                var err = Marshal.GetLastWin32Error();
                throw new EngineException(
                    "无法构建中等完整性安全描述符，请改选普通安装目录后重试。",
                    $"ConvertStringSecurityDescriptorToSecurityDescriptorW failed err={err}");
            }

            if (!GetSecurityDescriptorSacl(sd, out var saclPresent, out var pSacl, out _) || !saclPresent || pSacl == IntPtr.Zero)
            {
                var err = Marshal.GetLastWin32Error();
                throw new EngineException(
                    "无法读取中等完整性安全标签，请改选普通安装目录后重试。",
                    $"GetSecurityDescriptorSacl failed err={err}");
            }

            var status = SetNamedSecurityInfoW(
                path,
                SE_FILE_OBJECT,
                LABEL_SECURITY_INFORMATION,
                IntPtr.Zero,
                IntPtr.Zero,
                IntPtr.Zero,
                pSacl);
            if (status != 0)
            {
                throw new EngineException(
                    "无法将安装目录或文件设为正常（中等）完整性级别，请改选普通安装目录或以正常用户权限重试安装。",
                    $"SetNamedSecurityInfoW failed status={status}");
            }
        }
        finally
        {
            if (sd != IntPtr.Zero) LocalFree(sd);
        }
    }

    private static uint ReadIntegrityRid(IntPtr sid, string source)
    {
        if (sid == IntPtr.Zero || !IsValidSid(sid))
        {
            throw new EngineException(
                "无法识别完整性安全标识符，请改选普通安装目录后重试。",
                $"Invalid SID from {source}");
        }

        var countPtr = GetSidSubAuthorityCount(sid);
        if (countPtr == IntPtr.Zero)
        {
            throw new EngineException(
                "无法读取完整性安全标识符层级数，请改选普通安装目录后重试。",
                $"GetSidSubAuthorityCount returned NULL from {source}");
        }

        var count = Marshal.ReadByte(countPtr);
        if (count == 0)
        {
            throw new EngineException(
                "完整性安全标识符缺少级别值，请改选普通安装目录后重试。",
                $"SID has 0 sub-authorities from {source}");
        }

        var ridPtr = GetSidSubAuthority(sid, (uint)(count - 1));
        if (ridPtr == IntPtr.Zero)
        {
            throw new EngineException(
                "无法读取完整性级别值，请改选普通安装目录后重试。",
                $"GetSidSubAuthority returned NULL from {source}");
        }

        return (uint)Marshal.ReadInt32(ridPtr);
    }
}
