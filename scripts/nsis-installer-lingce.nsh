; LingCe Agent (灵策智能体) installer branding overlay.
; Pre-defines the brand hooks consumed by zy-theme.nsh, then reuses the
; shared installer script unchanged. Jade #18A673 / paper #F4F3EE come from
; the LingCe brand tokens; bitmap flat zones in build/installer-assets-lingce
; must match ZY_COLOR_BG exactly.

!define ZY_BRAND_ASSETS_DIR "${PROJECT_DIR}\build\installer-assets-lingce"
!define ZY_COLOR_BRAND 0x18A673
!define ZY_COLOR_BG 0xF4F3EE

!include "${PROJECT_DIR}\scripts\nsis-installer.nsh"
