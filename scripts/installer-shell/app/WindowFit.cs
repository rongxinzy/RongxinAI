namespace ZhiYuan.Setup.Shell;

/// <summary>
/// Pure sizing math for the setup window.
///
/// WindowFit.Fit computes logical target dimensions in CSS/logical pixels (e.g. 860x560
/// clamped to the work area). WinForms host window must multiply the logical dimensions
/// by the screen DPI scale (DeviceDpi / 96f) so that the physical ClientSize provides
/// the full logical viewport to WebView2 without truncation at 150%/200% scaling.
/// </summary>
internal static class WindowFit
{
    internal const int DesignWidth = 860;
    internal const int DesignHeight = 560;
    internal const int MinWidth = 600;
    internal const int MinHeight = 400;
    internal const int EdgeMargin = 32;
    private const int AbsoluteFloor = 320;

    /// <summary>
    /// Client size in logical pixels for a work area given in physical pixels and
    /// the window's DPI scale (96 dpi => 1.0). Never exceeds the work area, even
    /// when the panel is smaller than the supported minimum.
    /// </summary>
    internal static (int Width, int Height) Fit(
        int workAreaWidth,
        int workAreaHeight,
        float dpiScale)
    {
        var scale = dpiScale > 0f ? dpiScale : 1f;
        var availableWidth = (int)Math.Floor(workAreaWidth / scale) - EdgeMargin;
        var availableHeight = (int)Math.Floor(workAreaHeight / scale) - EdgeMargin;
        return (
            ClampToDesign(DesignWidth, MinWidth, availableWidth),
            ClampToDesign(DesignHeight, MinHeight, availableHeight));
    }

    private static int ClampToDesign(int design, int minimum, int available) =>
        Math.Min(design, available >= minimum ? available : Math.Max(AbsoluteFloor, available));
}
