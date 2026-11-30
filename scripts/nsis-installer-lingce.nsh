; LingCe Agent (灵策智能体) installer branding overlay.
; Pre-defines the brand hooks consumed by zy-theme.nsh and nsis-installer.nsh,
; then reuses the shared installer script unchanged. Jade #18A673 / paper
; #F4F3EE come from the LingCe brand tokens; bitmap flat zones in
; build/installer-assets-lingce must match ZY_COLOR_BG exactly.

!define ZY_BRAND_ASSETS_DIR "${PROJECT_DIR}\build\installer-assets-lingce"
!define ZY_COLOR_BRAND 0x18A673
!define ZY_COLOR_BG 0xF4F3EE

; Isolation from any ZhiYuan install on the same machine: own data roots and
; own brand name in installer messages.
!define ZY_APPDATA_ROOT "$APPDATA\LingCeAgent"
!define ZY_RUNTIME_ROOT "$LOCALAPPDATA\LingCeAgent\runtimes"
!define ZY_BRAND_ZH "灵策"
!define ZY_BRAND_ZHT "靈策"
!define ZY_BRAND_EN "LingCe"
!define ZY_PRODUCT_ZH "灵策智能体"
!define ZY_PRODUCT_ZHT "靈策智能體"
!define ZY_PRODUCT_EN "LingCe Agent"

!include "${PROJECT_DIR}\scripts\nsis-installer.nsh"
