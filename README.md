<p align="center">
  <img src="assets/logo.jpg" width="128" height="128" alt="Android Farm Studio Logo" style="border-radius: 24px;" />
</p>

<h1 align="center">Android Farm Studio</h1>

<p align="center">
  <b>Standalone Multi-Device Android Live Screen, Bulk Control, File Explorer & Master-Slave Sync Studio</b><br/>
  <i>No Docker • No Node.js Required • English & فارسی • Dark & Light Themes</i>
</p>

<p align="center">
  <a href="README.md"><b>English</b></a> •
  <a href="README.fa.md"><b>فارسی (Persian Guide)</b></a> •
  <a href="https://github.com/doradrme/android-farm-studio/releases"><b>Download Windows EXE</b></a>
</p>

<p align="center">
  <a href="https://github.com/doradrme/android-farm-studio/releases"><img src="https://img.shields.io/github/v/release/doradrme/android-farm-studio?style=for-the-badge&color=4f7cff" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge" alt="License" /></a>
  <a href="#support--donate"><img src="https://img.shields.io/badge/Support-USDT%20BEP20%20%7C%20TRC20-ec4899?style=for-the-badge&logo=tether&logoColor=white" alt="Donate USDT" /></a>
</p>

---

## Screenshots

<p align="center">
  <img src="assets/screenshot-dark.png" alt="Android Farm Studio — Dark Mode Multi-Screen Dashboard" width="100%" />
</p>

---

## Features

- **Real-Time Interactive Multi-Screen Grid (30 FPS):**
  - Ultra-low-latency WebSocket + Canvas streaming via `minicap` (with automatic `screencap` fallback for legacy Android 4.4+ devices).
  - Direct instant touch, swipe, and mouse-wheel scroll via isolated `minitouch` right on every device card and inside the Zoom/Inspector modal.
  - **Drag-to-resize** any card corner (or use the slider / pixel input) to resize all screens simultaneously.
  - Persistent device numbering (`#1`, `#2`, ...) with editable names, notes, Online/Offline filters, and Reset Numbers.
  - Toggleable real-time **per-device CPU & RAM** monitor + customizable single-row colored icon badges (Model, OS, Local IP, Public IP + Country, Battery, Temp, CPU, Notes).
- **Built-In Device Inspector (Per Device):**
  - **Live Screen:** Large interactive control with navigation keys and Unicode/RTL text input.
  - **File Explorer:** Browse `/sdcard` and device directories, upload files, download files, and delete files.
  - **Device Info:** Complete hardware, OS, Display, Battery, CPU/ABI, Network, Public IP, Storage & Memory details.
  - **Logs (Logcat):** Live Android logcat viewer with level filter (`V/D/I/W/E`), keyword search, auto-refresh, and clear.
- **Bulk Operations (Parallel Across Selected Devices):**
  - **Share PC Internet & VPN over USB:** Built-in HTTP/HTTPS proxy (`:8888`) for Chrome/HTTP apps + built-in SOCKS5 proxy (`:8889`) with one-click Telegram SOCKS5 setup.
  - **Connectivity & Toggles:** Wi-Fi On/Off + Network Scanner + Automated Wi-Fi Connect, Bluetooth, Airplane Mode, Mobile Data, Auto-Rotate, Stay Awake, Brightness, Wake/Sleep, Reboot.
  - **Apps & APK:** Bulk APK install (including vendor/GlocalMe installer support), full app list (incl. Chrome & system apps), Launch, Clear Data, Uninstall, Open URL.
  - **Clipboard & Typing:** Full Unicode/Persian clipboard with Copy + Paste to all devices.
  - **Screenshots & ADB Shell:** Parallel screenshots with gallery download + Bulk ADB Shell console with live toast notifications.
- **Master → Slaves Live Sync:**
  - Pick any device as **Master**; every tap, swipe, scroll, Home/Back/Recents press, and text input mirrors simultaneously to all selected devices (auto-scaled to each device's screen resolution).

---

## Quick Start (Windows Portable EXE)

1. Download **`AndroidFarmStudio-v1.1.0-win-x64.zip`** from [Releases](https://github.com/doradrme/android-farm-studio/releases).
2. Extract the ZIP anywhere on Windows.
3. Enable **USB Debugging** on your Android devices and connect them via USB.
4. Double-click **`AndroidFarmStudio.exe`** — keep the console window open (close it anytime to stop the server) and the dashboard opens automatically at `http://127.0.0.1:7200/`.

### Enable USB Debugging on Android
1. Open **Settings → About Phone** and tap **Build Number** (or **MIUI Version**) 7 times.
2. Open **Settings → Developer Options** and enable **USB Debugging**.
3. *(Xiaomi / MIUI / Oppo)* Also enable **Install via USB** and **USB Debugging (Security settings)**.
4. Connect via USB and tap **Always allow from this computer**.

---

## Run from Source (Optional)

Requires Node.js >= 22:

```bash
node server.mjs --open
```

---

## Support / Donate

If **Android Farm Studio** saves you time and you'd like to support future updates, you can buy me a coffee with USDT:

- **USDT (BEP20 / BSC):** `0xDbf449c8fB805802c68585208F6a540815e310c0`
- **USDT (TRC20 / TRON):** `TQBCFejSpHcy12zWUjmXFxooA3vJVSzc8X`

---

Copyright © 2026 **dordar** — Released under the [MIT License](LICENSE).
