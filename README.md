# Android Farm Studio

**Standalone Multi-Device Android Screen Streaming, Bulk Management & Master-Slave Sync Control Panel**
*No Docker • No Node.js Required • Bilingual (English / فارسی) • Dark & Light Themes*

Copyright © 2026 **dordar**

---

## Features

- **Real-Time Interactive Multi-Screen Grid (30 FPS):**
  - Low-latency WebSocket + Canvas streaming via `minicap` (with automatic `screencap` fallback for legacy Android 4.4+ devices).
  - Ultra-fast touch, swipe, and scroll via isolated `minitouch` directly on every device card and inside the Zoom modal.
  - Drag any card corner (or use the slider / pixel input) to resize all screens simultaneously.
  - Persistent device numbering (`#1`, `#2`, ...) with editable names, notes, online/offline filters, and Reset Numbers.
  - Real-time per-device **CPU & RAM** monitor (toggleable) + customizable device info icon badges (Model, OS, Local IP, Public IP + Country, Battery, Temp, CPU, Notes).
- **Bulk Operations (Parallel Across Selected Devices):**
  - **Share PC Internet & VPN over USB:** Built-in HTTP/HTTPS proxy (`:8888`) + SOCKS5 proxy (`:8889`) with one-click Telegram SOCKS5 setup.
  - **Connectivity & Toggles:** Wi-Fi On/Off + Network Scanner + Automated Wi-Fi Connect, Bluetooth, Airplane Mode, Mobile Data, Auto-Rotate, Stay Awake, Brightness, Wake/Sleep, Reboot.
  - **Apps & APK:** Bulk APK install (including GlocalMe/vendor installer support), full app list (incl. Chrome & system apps), Launch, Clear Data, Uninstall, Open URL.
  - **Clipboard & Typing:** Full Unicode/Persian clipboard via auto-installed `STFService` + Copy & Paste to all devices.
  - **Screenshots & ADB Shell:** Parallel screenshots with gallery download + Bulk ADB Shell console with live toast notifications.
- **Master → Slaves Sync Control:**
  - Pick any device as **Master**; every tap, swipe, scroll, Home/Back/Recents press, and text input mirrors simultaneously to all selected devices (auto-scaled to each device's screen resolution).

## Quick Start (Windows Portable EXE)

1. Download **`AndroidFarmStudio-v1.0.0-win-x64.zip`** from [Releases](https://github.com/doradrme/android-farm-studio/releases).
2. Extract the ZIP anywhere on Windows.
3. Connect your Android devices via USB (with USB Debugging enabled).
4. Double-click **`AndroidFarmStudio.exe`** — the dashboard opens automatically at `http://127.0.0.1:7200/`.

## Run from Source (Optional)

Requires Node.js >= 22:

```bash
node server.mjs --open
```

---

Made with ❤️ by **dordar** (`© dordar`).
