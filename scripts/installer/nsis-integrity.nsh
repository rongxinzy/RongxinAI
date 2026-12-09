; Native Win32 Mandatory Integrity Control (MIC) helpers for the NSIS installer.
; Zero PowerShell, zero Add-Type/csc.exe, zero %TEMP% writes, Smart App Control
; (4551) / WDAC / Constrained Language Mode safe, locale-independent on zh-CN.
; Always uses LABEL_SECURITY_INFORMATION (0x10) ALONE (non-admin per-user safe;
; NEVER uses PROTECTED_SACL_SECURITY_INFORMATION / 0x40000000).

!ifndef BUILD_UNINSTALLER

; Out: $0 = "0" (RID >= 0x2000), "2" (Low/Untrusted), "1" (Win32 error); $1 = detail
Function ZY_CheckProcessIntegrity
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9

  StrCpy $0 "1"
  StrCpy $1 "integrity-check-failed"
  StrCpy $3 0 ; hToken
  StrCpy $6 0 ; buffer

  System::Call 'kernel32::GetCurrentProcess() p .r2'
  System::Call 'advapi32::OpenProcessToken(p r2, i 0x0008, *p .r3) i .r4 ?e'
  Pop $5
  ${If} $4 == 0
  ${OrIf} $3 == 0
    StrCpy $1 "OpenProcessToken failed err=$5"
    Goto _cpi_cleanup
  ${EndIf}

  StrCpy $5 0
  System::Call 'advapi32::GetTokenInformation(p r3, i 25, p 0, i 0, *i .r5) i'
  IntCmpU $5 8 _cpi_alloc _cpi_len_err _cpi_alloc
  _cpi_len_err:
    StrCpy $1 "GetTokenInformation length=$5"
    Goto _cpi_cleanup

  _cpi_alloc:
  System::Alloc $5
  Pop $6
  ${If} $6 == 0
    StrCpy $1 "System::Alloc($5) failed"
    Goto _cpi_cleanup
  ${EndIf}

  System::Call 'advapi32::GetTokenInformation(p r3, i 25, p r6, i r5, *i .r5) i .r4 ?e'
  Pop $7
  ${If} $4 == 0
    StrCpy $1 "GetTokenInformation failed err=$7"
    Goto _cpi_cleanup
  ${EndIf}

  ; TOKEN_MANDATORY_LABEL.Label.Sid at offset 0 (PSID)
  System::Call '*$6(p .r7)'
  System::Call 'advapi32::IsValidSid(p r7) i .r4'
  ${If} $4 == 0
    StrCpy $1 "Invalid token integrity SID"
    Goto _cpi_cleanup
  ${EndIf}

  System::Call 'advapi32::GetSidSubAuthorityCount(p r7) p .r8'
  ${If} $8 == 0
    StrCpy $1 "GetSidSubAuthorityCount returned NULL"
    Goto _cpi_cleanup
  ${EndIf}
  System::Call '*$8(&i1 .r9)'
  IntOp $9 $9 & 0xFF
  ${If} $9 <= 0
    StrCpy $1 "Token integrity SID has 0 sub-authorities"
    Goto _cpi_cleanup
  ${EndIf}
  IntOp $9 $9 - 1

  System::Call 'advapi32::GetSidSubAuthority(p r7, i r9) p .r8'
  ${If} $8 == 0
    StrCpy $1 "GetSidSubAuthority returned NULL"
    Goto _cpi_cleanup
  ${EndIf}
  System::Call '*$8(i .r9)'

  IntCmpU $9 0x2000 _cpi_ok _cpi_low _cpi_ok
  _cpi_low:
    StrCpy $0 "2"
    StrCpy $1 "low-process-integrity rid=$9"
    Goto _cpi_cleanup
  _cpi_ok:
    StrCpy $0 "0"
    StrCpy $1 "process-integrity-ok rid=$9"

  _cpi_cleanup:
  ${If} $6 != 0
    System::Free $6
  ${EndIf}
  ${If} $3 != 0
    System::Call 'kernel32::CloseHandle(p r3)'
  ${EndIf}

  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
FunctionEnd

; Stack in: Push <path>, Push <sddl> ("S:(ML;OICI;NW;;;ME)" or "S:(ML;;NW;;;ME)")
; Out: $0 = "0" (OK) or "1" (error); $1 = detail
Function ZY_SetMediumIntegrity
  Exch $2 ; $2 = sddl
  Exch
  Exch $3 ; $3 = path
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8

  StrCpy $0 "1"
  StrCpy $1 "set-integrity-failed"
  StrCpy $4 0 ; pSD

  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w r2, i 1, *p .r4, p 0) i .r5 ?e'
  Pop $6
  ${If} $5 == 0
  ${OrIf} $4 == 0
    StrCpy $1 "ConvertSDDL failed err=$6"
    Goto _smi_cleanup
  ${EndIf}

  StrCpy $5 0 ; bSaclPresent
  StrCpy $6 0 ; pSacl
  StrCpy $7 0 ; bSaclDefaulted
  System::Call 'advapi32::GetSecurityDescriptorSacl(p r4, *i .r5, *p .r6, *i .r7) i .r8 ?e'
  Pop $7
  ${If} $8 == 0
  ${OrIf} $5 == 0
  ${OrIf} $6 == 0
    StrCpy $1 "GetSecurityDescriptorSacl failed err=$7"
    Goto _smi_cleanup
  ${EndIf}

  ; SE_FILE_OBJECT=1, LABEL_SECURITY_INFORMATION=0x10 ALONE
  System::Call 'advapi32::SetNamedSecurityInfoW(w r3, i 1, i 0x10, p 0, p 0, p 0, p r6) i .r5'
  ${If} $5 != 0
    StrCpy $1 "SetNamedSecurityInfoW failed status=$5 path=$3"
    Goto _smi_cleanup
  ${EndIf}

  StrCpy $0 "0"
  StrCpy $1 "set-integrity-ok"

  _smi_cleanup:
  ${If} $4 != 0
    System::Call 'kernel32::LocalFree(p r4)'
  ${EndIf}

  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
FunctionEnd

; Stack in: Push <path>
; Out: $0 = "0" (RID >= 0x2000 or default), "2" (RID < 0x2000), "1" (error); $1 = detail
Function ZY_VerifyMediumIntegrity
  Exch $2 ; $2 = path
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9

  StrCpy $0 "1"
  StrCpy $1 "verify-integrity-failed"
  StrCpy $3 0 ; pSD
  StrCpy $4 0 ; pSacl

  ; SE_FILE_OBJECT=1, LABEL_SECURITY_INFORMATION=0x10
  System::Call 'advapi32::GetNamedSecurityInfoW(w r2, i 1, i 0x10, p 0, p 0, p 0, *p .r4, *p .r3) i .r5'
  ${If} $5 != 0
    StrCpy $1 "GetNamedSecurityInfoW failed status=$5 path=$2"
    Goto _vmi_cleanup
  ${EndIf}

  ${If} $4 == 0
    StrCpy $0 "0"
    StrCpy $1 "integrity-ok rid=8192(default)"
    Goto _vmi_cleanup
  ${EndIf}

  ; ACL_SIZE_INFORMATION (12 bytes): AceCount at offset 0
  System::Alloc 12
  Pop $5
  ${If} $5 == 0
    StrCpy $1 "System::Alloc(12) failed"
    Goto _vmi_cleanup
  ${EndIf}
  System::Call 'advapi32::GetAclInformation(p r4, p r5, i 12, i 2) i .r6 ?e'
  Pop $7
  System::Call '*$5(i .r8)' ; $8 = AceCount
  System::Free $5
  ${If} $6 == 0
    StrCpy $1 "GetAclInformation failed err=$7"
    Goto _vmi_cleanup
  ${EndIf}

  StrCpy $9 0
  _vmi_loop:
    IntCmpU $9 $8 _vmi_default_ok _vmi_body _vmi_default_ok
  _vmi_body:
    StrCpy $5 0
    System::Call 'advapi32::GetAce(p r4, i r9, *p .r5) i .r6 ?e'
    Pop $7
    ${If} $6 == 0
    ${OrIf} $5 == 0
      StrCpy $1 "GetAce($9) failed err=$7"
      Goto _vmi_cleanup
    ${EndIf}

    ; SYSTEM_MANDATORY_LABEL_ACE (identical layout on x86 & x64):
    ; [0] AceType(&i1)=0x11, [1] AceFlags(&i1) (skip INHERIT_ONLY_ACE=0x08),
    ; [2] AceSize(&i2), [4] Mask(i),
    ; [8] SID.Revision(&i1)=1, [9] SID.SubAuthorityCount(&i1)=1,
    ; [10..15] IdentifierAuthority(&i1 x6, [5]=16), [16] SID.SubAuthority[0](i)=RID
    System::Call '*$5(&i1 .r6, &i1 .r7)'
    IntOp $6 $6 & 0xFF
    IntOp $7 $7 & 0x08
    ${If} $6 == 17
    ${AndIf} $7 == 0
      System::Call '*$5(&i1, &i1, &i2, i, &i1 .r6, &i1 .r7, &i1, &i1, &i1, &i1, &i1, &i1 .r8, i .r9)'
      IntOp $6 $6 & 0xFF
      IntOp $7 $7 & 0xFF
      IntOp $8 $8 & 0xFF
      ${If} $6 != 1
      ${OrIf} $7 != 1
      ${OrIf} $8 != 16
        StrCpy $1 "Unexpected mandatory SID (rev=$6 cnt=$7 auth=$8)"
        Goto _vmi_cleanup
      ${EndIf}
      IntCmpU $9 0x2000 _vmi_ok _vmi_low _vmi_ok
      _vmi_low:
        StrCpy $0 "2"
        StrCpy $1 "low-integrity rid=$9 path=$2"
        Goto _vmi_cleanup
      _vmi_ok:
        StrCpy $0 "0"
        StrCpy $1 "integrity-ok rid=$9"
        Goto _vmi_cleanup
    ${EndIf}

    IntOp $9 $9 + 1
    Goto _vmi_loop

  _vmi_default_ok:
    StrCpy $0 "0"
    StrCpy $1 "integrity-ok rid=8192(no-ml-ace)"

  _vmi_cleanup:
  ${If} $3 != 0
    System::Call 'kernel32::LocalFree(p r3)'
  ${EndIf}

  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
FunctionEnd

!endif
