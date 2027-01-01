# DeskKit

Cross-platform desktop utility toolkit (Electron) for hardware monitor control over DDC/CI, specifically tested with the **LG 49WQ95C-W**.

Repository: [https://github.com/matrostik/deskkit](https://github.com/matrostik/deskkit)

## Features

- **Segmented Main Navigation**: Filter controls by **All**, **Audio**, **Picture**, and **Inputs** (mouse or `Left`/`Right` arrow keys), with a configurable default startup view.
- **Hardware Volume & Mute Control**: Adjusts speaker volume (`VCP 0x62`) and mute state (`VCP 0x8D`) directly on the monitor rather than relying on OS software attenuation.
- **Hardware Brightness & Contrast Control**: Independent sliders for monitor brightness (`VCP 0x10`) and contrast (`VCP 0x12`), sharing one level control with customizable fine/large steppers, `25 / 50 / 75 / 100` preset chips, arrow keys, and mouse wheel support. If a feature is locked by the monitor (for example HDR brightness), only that card shows the error.
- **Input Source Switching & Custom Port Labels**: Switch between DisplayPort 1 (`15`), DisplayPort 2 (`16`), HDMI 1 (`17`), and USB-C (`18`) via `VCP 0x60`. Show/hide individual ports and assign custom friendly names (up to 24 characters).
- **Display Standby / Power Control**: Put the display into low-power standby mode (`VCP 0xD6`) with one click (Windows).
- **System Volume Sync & Alignment**: Keeps monitor volume and mute aligned with the OS volume (enabled by default). When sync starts, the lower of the two volumes wins (and both mute if either is muted) so the monitor never jumps louder.
  - **Windows**: Bidirectional sync via `scripts/windows-audio-listener.ps1`. It reconnects, and aligns the volumes again, when the default output device changes or returns after sleep. While another output, such as a headset, is in use, the volume card, mute and volume shortcuts control that output's Windows volume instead and the monitor's volume is left alone. This works without a supported monitor too.
  - **macOS**: Polls macOS output volume; when the HDMI output has no system volume control, falls back to the compiled `scripts/mac-media-keys` Swift helper to listen for keyboard volume keys (requires Input Monitoring permission).
- **Customizable Global Shortcuts**: Configure Electron accelerators for Volume Up/Down and Brightness Up/Down. `+Shift` fine-step variants are registered automatically unless another binding already claims that combo. Invalid, duplicate, or taken shortcuts are refused or reported in Settings without breaking working bindings, and active shortcuts are shown live in the footer.
- **Audio Device Switching** (Windows): Lists the connected outputs and microphones and switches between them from the **Sound** section, the tray, or a global shortcut per device.
- **Windows Key Lock** (Windows): Blocks the left, right, or both Windows keys while you play, either only while a full-screen app is in front or for as long as the lock is on. Toggle it from the titlebar or tray. It is off by default, and quitting DeskKit always unblocks the keys.
- **Layout Fix** (Windows and macOS): Notices when you typed a word in the wrong keyboard layout, such as `ghbdsn` for `привіт`, replaces it when you press Space, and switches the keyboard. A hotkey undoes a fix or converts any word. It is off by default.
- **Platform Capability Detection**: Features unavailable on the current OS (such as standby/power on macOS `m1ddc`) are automatically disabled with an explanation.
- **Titlebar Quick Actions & Themes**: Toggle Light/Dark mode and (on Windows) the Windows key lock right from the titlebar. Supports **System**, **Light**, and **Dark** themes.
- **System Tray & Single-Instance Lifecycle**: Closing the window hides DeskKit to the tray. Right-click the tray icon to open the window, use the Monitor section (global shortcuts, system-volume sync, Monitor settings), Sound section on Windows (output, microphone, Open Sound), Gaming section on Windows (Windows key lock, keys to block, when to block, Open Gaming), Keyboard section (layout fix, Open Keyboard), switch appearance, open Settings, or quit. A single-instance lock prevents duplicate windows, and *Launch at login* stays aligned with the OS setting as source of truth.
- **Persistent Settings & Legacy Migration**: Preferences are stored in Electron's `userData/settings.json`. On first run, if no DeskKit settings file exists, DeskKit automatically copies an existing `Monitron` / `monitron` `settings.json` without removing the old file.
- **Resilient DDC/CI Control & Error Handling**: Serializes bursts of changes per feature, retries transient DDC/CI errors and glitched readbacks, and strips PowerShell/Electron wrapper noise from UI notices.
- **Hardware Diagnostics**: Includes a read-only probe script (`npm run probe`) plus **Config folder** and **Copy diagnostics** actions in **Settings → About**.

## Platform Support

| Feature | Windows (`dxva2`) | macOS Apple Silicon (`m1ddc`) |
| --- | :---: | :---: |
| Volume (`VCP 0x62`) | Yes | Yes |
| Brightness (`VCP 0x10`) | Yes | Yes |
| Contrast (`VCP 0x12`) | Yes | Yes |
| Input switch (`VCP 0x60`) | Yes | Yes |
| Mute (`VCP 0x8D`) | Yes | Yes |
| Standby / Power (`VCP 0xD6`) | Yes | No |
| System volume sync | Yes (`windows-audio-listener.ps1`) | Yes (volume polling + `mac-media-keys` fallback) |
| Global shortcuts | Yes | Yes |
| Audio device switching | Yes (`windows-audio-devices.ps1`) | No |
| Windows key lock | Yes | No |
| Layout fix | Yes | Yes (`mac-layout-fix`) |
| Launch at login | Yes | Yes |

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or higher recommended)
- **Windows**: PowerShell 5.1+ / `pwsh` and a DDC/CI-capable connection (DisplayPort, HDMI, or USB-C supporting DDC/CI pass-through).
- **macOS**: Apple Silicon Mac (M1/M2/M3/M4) and Apple Command Line Tools (`xcode-select --install`) to compile the bundled `m1ddc` utility and the `mac-media-keys` and `mac-layout-fix` helpers.

## Installation

```bash
# Clone the repository
git clone https://github.com/matrostik/deskkit.git
cd deskkit

# Install dependencies
npm install
```

### macOS Build Step

On Apple Silicon macOS, compile the bundled `m1ddc` helper and the `mac-media-keys` and `mac-layout-fix` Swift helpers before launching:

```bash
npm run build:mac
```

If macOS blocks keyboard volume keys on an HDMI output without system volume, DeskKit prompts once with an **Open Settings** button: allow **DeskKit** in **System Settings → Privacy & Security → Input Monitoring**. The keys start working as soon as you allow it. DeskKit is signed ad hoc (`local.deskkit.app`) with no developer certificate, so each build has a new signature and macOS forgets this permission whenever you install a new build, even if the switch still looks on: remove DeskKit from the list with **–** and add it again.

The layout fix needs **DeskKit** in **System Settings → Privacy & Security → Accessibility**. On macOS 27.3 and later that list is only for assistive apps, so use **System & App Protection Override** instead: click **+**, choose DeskKit, and pick **Override System Protections**. **Choose Apps** is not enough, because it does not let DeskKit see or send key presses. macOS no longer asks by itself, so add DeskKit there by hand. Until you allow it, the Keyboard section says it is waiting for permission, and it starts working as soon as you do.

## Usage

### Run Development Application

```bash
npm start
```

- Closing the main window keeps DeskKit running in the system tray.
- Right-click the tray icon to show the window, toggle Monitor options or open **Monitor settings…**, manage Windows key lock under **Gaming** (Windows), manage Layout fix or open **Keyboard**, change appearance, open **Settings…**, or choose **Quit** to exit.

### Window Layout

The side rail on the left switches between these sections:

- **Monitor**: The monitor's name, connection status, and controls. The refresh and gear buttons beside the name re-read the monitor and open **Monitor settings**.
- **Sound** (Windows): The computer's audio devices.
- **Gaming** (Windows): The Windows key lock.
- **Keyboard**: The layout fix.
- **Settings**: Settings for DeskKit itself. **Settings…** in the tray menu opens this too.

### Monitor

Use the segmented category bar at the top of the Monitor section (or `Left`/`Right` arrow keys):

- **All**: Full overview showing Volume, Brightness, Contrast, and Inputs & Standby.
- **Audio**: Speaker Volume, Mute toggle (when supported), steppers, and presets.
- **Picture**: Brightness and Contrast sliders, steppers, and presets.
- **Inputs**: Custom-labeled input port switcher and Sleep Display trigger (when supported).

### Monitor Settings

Open from the gear button beside the monitor's name:

1. **General**:
   - **Default monitor tab**: `All`, `Audio`, `Picture`, or `Inputs`.
   - **Sync with system volume**: Follow the computer's volume and media keys (on by default). On Windows, the volume card then controls whichever output is in use. When off, it always controls the monitor.
   - **Connection**: Target display, DDC/CI VCP protocol codes, and active platform backend.

2. **Steps**:
   - **Step sizes (%)**: Whole percentages from `1` to `100` for Fine, Large, and Shortcut steps:
     - Speaker volume defaults: Fine `1%`, Large `5%`, Shortcut `2%`.
     - Brightness defaults: Fine `1%`, Large `10%`, Shortcut `5%`.
     - Contrast defaults: Fine `1%`, Large `10%`.

3. **Ports**:
   - **Monitor ports**: Show/hide ports and edit custom labels (up to 24 characters) for Port `15` (*DisplayPort 1*), `16` (*DisplayPort 2*), `17` (*HDMI 1*), and `18` (*USB-C*).

4. **Shortcuts**:
   - **Global hotkeys**: Toggle *Enable global shortcuts* (off by default).
   - **Key bindings**: Customize Electron accelerators for Volume Up (`CommandOrControl+Alt+Up`), Volume Down (`CommandOrControl+Alt+Down`), Brightness Up (`CommandOrControl+Alt+Right`), and Brightness Down (`CommandOrControl+Alt+Left`). Adding `Shift` automatically binds the fine-step version unless already claimed by another shortcut.

### Sound (Windows)

- **Output** and **Microphone**: Click a connected device to use it. This changes both the default device and the default communications device, so calls move too. Apps set to a device of their own keep using it.
- **Set shortcut**: Click it and press the keys. They need `Ctrl`, `Alt` or `Win`, except for `F1`–`F24`. These shortcuts work even when *Enable global shortcuts* is off. One output and one microphone can share a shortcut, which then switches both. A tray notification says what happened; Windows may hide it while a full-screen app is in front.
- **Rename**: A name of up to 24 characters, used only in DeskKit. Leave it empty to go back to the Windows name.
- A disconnected device stays in the list if it has a shortcut. DeskKit recognizes it when it returns, even if Windows gives it a new ID, unless two connected devices have the same name.

Windows has no documented way to change the default device, so DeskKit uses the same internal interface as other audio switchers (`IPolicyConfig`). If a Windows update breaks it, DeskKit says that switching failed, and **Windows sound settings…** opens the system's own page.

### Gaming (Windows)

- **Block the Windows key**: Turns the lock on or off (off by default) and shows whether a key is blocked right now.
- **Keys to block**: `Left` (default), `Right`, or `Both`.
- **When to block**: `Full-screen apps` (default) or `Always`. Full-screen video also counts as a full-screen app. For windowed games, use `Always`.
- The lock may not work while an app running as administrator is in front, unless DeskKit also runs as administrator. Some anti-cheat systems may object to keyboard hooks, so check your game's rules.

### Keyboard

- **Fix wrong keyboard layout**: Turns the layout fix on or off (off by default) and shows whether it is paused.
- **Fix automatically after Space**: On by default. When off, only the hotkey changes text.
- **Pause in full-screen apps**: On by default. The hotkey is off there too.
- **Languages**: Which of your installed languages take part. The system's own spell checker decides what is a word, so a language without a Windows or macOS dictionary works only with the hotkey. Chinese, Japanese and Korean are not supported.
- **Undo or convert hotkey**: On Windows, `Ctrl+Alt+Space` (default) or `Pause`. On macOS, `⌃⇧Space` (default) or `⌥⇧Space`. Right after a fix, it brings your text back, and that word is left alone until the layout fix restarts. Otherwise it converts the last word to your next language; press it again to go on to the one after.
- **Paused apps**: Apps where text is not fixed automatically. Terminals, code editors and password managers are listed at first. The hotkey still works there. On Windows, enter the program file, such as `slack.exe`; on macOS, enter the app name as Finder shows it, such as `Slack`.

A word is fixed only if it has at least 4 letters, is not a word in the current language, and is a word in exactly one of the others. Up to three words just before it are fixed too if they fit. The first word you type may be changed even if it is also a word in the current language: `we need` typed in Hebrew starts with a real Hebrew word.

**Privacy**: While the layout fix is on, a helper process sees every key press. It keeps the last few words in memory only, never writes or sends them anywhere, and does nothing in password fields. Of a word whose fix you undo, it remembers only a fingerprint.

**Limits**:
- Enter and Tab do not fix the word before them.
- Words typed with a dead key (such as `'` on *US-International*) are left alone.
- On Windows, it does not work in apps running as administrator, unless DeskKit also runs as administrator.
- On macOS, it needs the Accessibility permission (System & App Protection Override on macOS 27.3 and later). Each DeskKit build has a new signature, so after you install a new build, remove DeskKit from that list with **–** and add it again.
- Some antivirus or anti-cheat software may object to a program that reads and sends key presses.

### App Settings

1. **General**:
   - **Appearance**: `System`, `Light`, or `Dark` (also toggleable from the titlebar).
   - **Startup**: *Launch at login* and *Start in tray*.

2. **About**:
   - Shows DeskKit version, supported hardware features, runtime (`Electron` / `Node`), and repository URL.
   - Quick actions to open the local config folder and copy full diagnostic details to the clipboard.

### Diagnostics & Hardware Probing

Test whether your monitor responds to DDC/CI without changing settings:

```bash
npm run probe
```

> [!NOTE]
> Make sure DDC/CI is enabled in your monitor's OSD settings and that any KVM switch or dock passes DDC/CI signals through.

## Running Tests

Run the automated test suite with Node's built-in test runner:

```bash
npm test
```

On Windows with English (US), Hebrew and Ukrainian layouts, this also checks the layout fix with real key presses. It opens a small window and types into it for about 30 seconds, so do not use the keyboard or mouse meanwhile:

```bash
powershell -NoProfile -STA -ExecutionPolicy Bypass -File tests/manual/layout-fix-window.ps1
```

If a word is not fixed, turn off the layout fix in DeskKit and run this instead. It prints the reason after each word, but never the word:

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File tests/manual/layout-fix-trace.ps1
```

On macOS with the ABC, Hebrew and Ukrainian-PC layouts, this does the same in a new TextEdit document for about 20 seconds. Run `npm run build:mac` first, turn off the layout fix in DeskKit, and allow the terminal app under **Accessibility**. It stops if another app comes to the front:

```bash
tests/manual/mac-layout-fix-check.sh
```

## Building for Distribution

Packaged binaries and installers are built with `electron-builder`:

### Windows
```bash
# Builds a Windows installer (DeskKit Setup.exe)
npm run dist:win:installer

# Builds a portable 64-bit Windows executable (DeskKit.exe)
npm run dist:win

# Builds both installer and portable packages
npm run dist:win:all

# Unpacked directory build only
npx electron-builder --win --dir --x64
```

### macOS (Apple Silicon)
```bash
# Compiles m1ddc + mac-media-keys + mac-layout-fix and packages an arm64 DMG (DeskKit.dmg)
npm run dist:mac
```

*Note: macOS builds are signed ad hoc (`"identity": "-"`), so the app is signed as `local.deskkit.app` and macOS matches its privacy permissions to it. Without that, the app keeps Electron's own signature, and permissions granted to DeskKit never apply. There is no Developer ID certificate, so builds are not notarized. Windows binaries are unsigned.*

### Automated Releases (GitHub Actions)

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds both Windows (`x64` NSIS installer + portable `.exe`) and macOS Apple Silicon (`arm64` `.dmg`) packages on GitHub's runners after running `npm test`:

- **Run from GitHub (recommended)**: Open **Actions → Release → Run workflow** and pick a value from the `bump` dropdown:
  - `none` *(default)* — test build only (no commit, tag, or release). Download `windows` and `macos-arm64` from **Artifacts**.
  - `current` — tag and release the current `package.json` version without bumping (useful for the first release of a version like `v0.4.0`).
  - `patch` / `minor` / `major` — bump `package.json` and `package-lock.json`, run tests, build both OS packages with the new version, commit and tag `vX.Y.Z` on `master`, and create a **Draft** release (only pushed if both builds succeed).
  Once the workflow finishes, open **Releases**, review the **Draft** release, and click **Publish release**.
- **Or publish from a local tag**: Bump `package.json` and `package-lock.json` (e.g. `npm version patch --no-git-tag-version`), merge into `master`, then push a matching `vX.Y.Z` tag (`git tag v0.4.1 && git push origin v0.4.1`).

**Opening unsigned downloads**:
- **Windows**: If SmartScreen prompts, click **More info → Run anyway**.
- **macOS**: Drag DeskKit to `/Applications`. If Gatekeeper blocks it, run `xattr -cr /Applications/DeskKit.app` once. After upgrading, see the privacy permission note in [macOS Build Step](#macos-build-step).

## Project Structure

```
├── .github/workflows/
│   └── release.yml             # Builds Windows & macOS packages and creates draft releases
├── docs/                       # Application plan, research notes, and UI redesign proposals
│   ├── application-plan.md
│   ├── monitor-control-research.md
│   └── redesign-proposals/     # Interactive design variants explorer & mockups
├── scripts/                    # Platform helpers and tooling
│   ├── build_explorer.py       # Generates docs/redesign-proposals/index.html
│   ├── mac-input-sources.swift # macOS keyboard layouts, spell check, front app & focused field
│   ├── mac-layout-decider.swift # macOS twin of windows-layout-decider.cs
│   ├── mac-layout-fix.swift    # macOS layout fix helper: event tap, text replacement & layout switching
│   ├── mac-media-keys.swift    # macOS keyboard volume key listener (CGEvent tap)
│   ├── mac-typing-buffer.swift # macOS twin of windows-typing-buffer.cs
│   ├── probe-volume.ps1        # Read-only Windows DDC/CI probe script
│   ├── windows-audio-devices.ps1 # Audio device helper: input and output
│   ├── windows-audio-devices.cs # Lists audio devices & changes the default ones
│   ├── windows-audio-interfaces.cs # Windows audio definitions shared by both audio helpers
│   ├── windows-audio-listener.ps1 # Windows system volume/mute sync listener: input and output
│   ├── windows-audio-listener.cs # Follows the volume of the default output device
│   ├── windows-foreground.cs   # Full-screen app check shared by the keyboard helpers
│   ├── windows-layout-fix.ps1  # Layout fix helper: input and output
│   ├── windows-layout-fix.cs   # Layout fix helper: keyboard hook, text replacement & layout switching
│   ├── windows-layout-decider.cs # Decides whether a word was typed in the wrong layout
│   ├── windows-typing-buffer.cs # Remembers the last few words typed
│   ├── windows-key-lock.ps1    # Windows key blocking helper: input and output
│   ├── windows-key-lock.cs     # Windows key blocking helper: low-level keyboard hook
│   └── windows-volume.ps1      # Windows DDC/CI monitor control script (dxva2.dll)
├── src/                        # Electron application source
│   ├── audio-devices.js        # Audio device list, matching of saved devices & switching
│   ├── backend.js              # Unified platform backend interface & capability checks
│   ├── device-shortcuts.js     # Global shortcuts of audio devices & their conflicts
│   ├── errors.js               # Error message sanitization for UI notices
│   ├── index.html              # Application markup, side rail sections & tabbed settings UI
│   ├── layout-fix.js           # Layout fix configuration & states
│   ├── level-control.js        # Shared volume, brightness, and contrast card controller
│   ├── macos.js                # macOS m1ddc bridge & display matching
│   ├── main.js                 # Electron main process, tray, IPC & legacy settings migration
│   ├── monitor-controller.js   # Command serialization, burst handling & volume sync policy
│   ├── operations.js           # Feature/operation definitions and request validation
│   ├── powershell.js           # Absolute path of Windows PowerShell
│   ├── preload.js              # IPC context bridge
│   ├── renderer.js             # UI wiring, settings persistence, footer hints & About view
│   ├── settings.js             # Settings defaults, normalization, validation & migration
│   ├── shortcut-bindings.js    # Accelerator parsing, +Shift expansion & display formatting
│   ├── shortcuts.js            # Global shortcut registration & conflict reporting
│   ├── sound-view.js           # Sound section: device lists, renaming & shortcut recording
│   ├── style.css               # Tactile instrument light/dark theme stylesheet
│   ├── sync.js                 # OS audio sync & macOS media key integration
│   ├── volume.js               # Level/volume calculations and clamping
│   ├── volume-router.js        # Sends volume changes to the monitor or to another output in use
│   ├── win-key-lock.js         # Windows key lock configuration & states
│   ├── windows-helper.js       # Starts, restarts & reports on background helpers (Windows & macOS)
│   └── windows.js              # Windows PowerShell DDC/CI helper bridge
├── tests/                      # Automated unit & integration tests (node:test)
└── vendor/
    └── m1ddc/                  # m1ddc DDC/CI utility source for Apple Silicon
```

## License & Attribution

- Application code is private / proprietary unless otherwise specified.
- The bundled `m1ddc` helper in `vendor/m1ddc/` is provided under the [MIT License](vendor/m1ddc/LICENSE) (upstream revision `7339ceebb03f691b1eaeb8471dca301d215d19c8`).
