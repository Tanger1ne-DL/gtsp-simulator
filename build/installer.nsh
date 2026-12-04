; GTSP installer theme / DPI tweaks.
; Included before electron-builder's assisted installer pages.
ManifestDPIAware true

!define MUI_WELCOMEPAGE_TITLE "完全免费$\r$\n严禁转售 / 商用 / 其他用途"
!define MUI_WELCOMEPAGE_TEXT "GTSP Simulator · 卫戍协议模拟器$\r$\n仅用于提升《卫戍协议》游玩体验、帮助新玩家快速上手。$\r$\n资源来源：PRTS Wiki（非官方）。游戏素材版权归原权利方所有。"
!define MUI_WELCOMEPAGE_TITLE_3LINES
!define MUI_BGCOLOR "0x0A1218"
!define MUI_TEXTCOLOR "0xEAF6F7"

!macro customWelcomePage
  ; Interface.nsh may already have installed the default MUI colors; override
  ; just before the welcome page is generated.
  !undef MUI_BGCOLOR
  !define MUI_BGCOLOR "0A1218"
  !undef MUI_TEXTCOLOR
  !define MUI_TEXTCOLOR "EAF6F7"
  !insertmacro MUI_PAGE_WELCOME
!macroend
