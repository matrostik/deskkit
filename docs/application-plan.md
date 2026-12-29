# DeskKit — Windows and macOS application plan

Status: v0.4.0 shipped; KVM/USB handoff and replacement-Mac validation still pending. Decisions and status updated 2026-12-28.

## Decisions and current status

- **Goal:** control the built-in features of one LG 49WQ95C-W from Windows and macOS (with convenient switching between the computers if verified), alongside focused desktop utilities (Windows key lock and cross-platform Layout fix).
- **Application:** DeskKit uses a shared Electron interface (JavaScript) with a side rail (**Monitor**, **Gaming**, **Keyboard**, **Settings**), platform-specific monitor-control helpers, and background keyboard helpers. The first macOS target is Apple Silicon: the current M1 and a future M4 or M5 replacement. Intel Mac support is deferred.
- **Current wiring:** an external KCEVE DP+HD dual-monitor KVM serves the single LG monitor. Its remote button is important to the user; keep it until a replacement workflow is proven. The exact KCEVE model and host-to-port mapping remain unconfirmed.
- **Alternative under investigation:** connect Windows and Mac directly to the LG, use its built-in USB KVM, and switch computers through the app, a shortcut, or a compatible desk button. Replace the external KVM only after video, keyboard, mouse, and audio work reliably in both directions. The existing remote button is not assumed reusable.
- **Connection preference:** test the existing KCEVE first. For a direct comparison, use Windows DisplayPort and Mac USB-C when the hardware supports them. Exact compatibility and refresh rates require testing; no cable purchase is assumed.
- **Windows evidence:** DDC speaker-volume read/write and mute/unmute succeeded through the current setup, with the original volume and mute state restored. Windows packages (NSIS installer and portable x64) are configured in `package.json`; binaries are unsigned.
- **Implementation (as of v0.4.0, commit `90a846c`):**
  - **Monitor controls:** Volume (`VCP 0x62`), Mute (`VCP 0x8D`), Brightness (`VCP 0x10`), Contrast (`VCP 0x12`), and Input switching (`VCP 0x60`) are implemented on both Windows (`dxva2` via `scripts/windows-volume.ps1`) and macOS Apple Silicon (bundled MIT-licensed `vendor/m1ddc`). Standby/Power (`VCP 0xD6`) is implemented on Windows only and automatically disabled on macOS `m1ddc`.
  - **System volume sync & media keys:** enabled by default with alignment policy (when sync starts, the lower volume wins and both mute if either is muted). Windows uses bidirectional sync via `scripts/windows-audio-listener.ps1`. macOS polls output volume and falls back to the compiled `scripts/mac-media-keys` Swift helper on HDMI outputs without system volume (requires Input Monitoring; prompts once with an **Open Settings** button).
  - **Global shortcuts:** customizable Electron accelerators for Volume Up/Down and Brightness Up/Down with automatic `+Shift` fine-step variants, conflict refusal/reporting, and live footer hints (`src/shortcuts.js`, `src/shortcut-bindings.js`).
  - **Windows key lock (Windows):** **Gaming** section and titlebar/tray toggle powered by `scripts/windows-key-lock.ps1` + `scripts/windows-key-lock.cs` (using shared `scripts/windows-foreground.cs` and `src/windows-helper.js`). Blocks left, right, or both Windows keys either in full-screen apps or always.
  - **Layout fix (Windows & macOS):** **Keyboard** section powered by `src/layout-fix.js` + `src/windows-helper.js`, with Windows C# helpers (`windows-layout-fix.*`, `windows-layout-decider.cs`, `windows-typing-buffer.cs`) and macOS Swift helpers (`mac-layout-fix.swift`, `mac-input-sources.swift`, `mac-layout-decider.swift`, `mac-typing-buffer.swift`). Fixes words of 4+ letters typed in the wrong keyboard layout (and up to 3 preceding words), provides an undo/convert hotkey, respects paused apps and full-screen pause, and keeps typed text in memory only.
  - **UI & tray:** side-rail navigation separating **Monitor** (`All`, `Audio`, `Picture`, `Inputs` tabs + **Monitor settings** with `General`, `Steps`, `Ports`, `Shortcuts`), **Gaming** (Windows), **Keyboard** (Windows & macOS), and **Settings** (`General`, `About` with config folder and copy diagnostics). System tray menu exposes Monitor, Gaming (Windows), Keyboard, Appearance, Settings, and Quit. Titlebar has Light/Dark theme toggle and (on Windows) Windows key lock toggle.
  - **Settings & migration:** persisted in `userData/settings.json` with automatic first-run copy from legacy `Monitron` / `monitron` settings files.
  - **macOS packaging & signing:** `npm run dist:mac` compiles `m1ddc`, `mac-media-keys`, and `mac-layout-fix` and builds an arm64 DMG signed ad hoc (`"identity": "-"`, `appId: "local.deskkit.app"`, `hardenedRuntime: false`) so macOS matches privacy permissions to DeskKit instead of Electron. Builds are not notarized. On macOS 27.3 and later, Layout fix requires **System & App Protection Override → Override System Protections** rather than Accessibility.
- **Verification status:** the automated `node:test` suite has **262 tests** (258 pass on Windows; 4 macOS-shell sync tests skip on Windows). Manual real-keystroke Layout fix harnesses exist for Windows (`tests/manual/layout-fix-window.ps1`, `tests/manual/layout-fix-trace.ps1`) and macOS (`tests/manual/mac-layout-fix-check.sh`).
- **Next:** validate bidirectional app-controlled input switching and USB handoff on the real wiring, verify macOS mute/power feasibility if desired, re-run acceptance on any eventual M4/M5 replacement Mac, and keep the joystick and KCEVE remote available as recovery paths.

## Recommendation

Build a small tray/menu-bar utility whose first job is to change the LG 49WQ95C-W monitor's actual speaker volume. The chosen architecture is a shared Electron application with platform-specific monitor-control helpers. Keep support claims specific to a tested monitor, OS, computer, and connection.

The user identified the monitor as **LG 49WQ95C-W** and confirmed one physical monitor. Their current Mac uses **M1**, with an intended **M4 or M5 replacement**; the first release targets Apple Silicon only. The current Windows host reports an active `GSM / LG ULTRAWIDE` display through WMI. Windows DDC volume and mute have been tested through the present setup; firmware, exact cable mapping, Mac model/OS and future Mac choice remain unconfirmed. LG's [model page](https://www.lg.com/us/monitors/lg-49wq95c-w-ultrawide-monitor) documents speakers, HDMI, DisplayPort, USB-C, and PBP/PIP/KVM features; its [support page](https://www.lg.com/us/support/product/lg-49WQ95C-W.AUS) lists OnScreen Control for Windows and macOS. These do not constitute a model-specific VCP guarantee. Include PBP/audio-source behavior in testing if used.

## Connection recommendation and KVM requirements

User update: currently uses HDMI and “display” (interpreted provisionally as DisplayPort), with an **external KVM required for its remote switching button**. The user would consider the built-in KVM if the app can provide convenient switching. Their photo identifies the brand as **KCEVE** and the case text as **“DP+HD Dual Monitor KVM Switch.”** An exact model/revision is not readable, so do not assign a 202DH/8202DH model from appearance alone. Host-to-port mapping remains unknown; Mac architecture is confirmed as Apple Silicon (M1 now, planned M4/M5 replacement). Local WMI identifies an NVIDIA GeForce RTX 3060 Ti; verify which GPU actually drives the LG before selecting a GPU-specific backend.

Confirmed topology: **one physical monitor, the LG 49WQ95C-W**. The KCEVE case's dual-monitor capability does not introduce a second-display requirement. Its output-to-LG cable mapping and any PBP use remain unconfirmed. Plan normal full-screen switching between computers by default; validate PBP only if the user uses it. The proposed replacement therefore needs one display-input handoff plus USB keyboard/mouse and audio behavior. Do not interpret HDMI and DisplayPort as a combined bandwidth connection.

The [KCEVE manufacturer catalog](https://kceve.com/products/) covers multiple KVM families. No exact-match primary-source documentation establishing DDC/CI passthrough or a host software-control API was identified from this photo. Treat both as unknown; do not promise app control of the KCEVE itself, keyboard-hotkey support, remote-button reuse, or 5120×1440 refresh support based on other KCEVE models. Keep its physical remote operational during validation.

**Recommendation: test the current wiring first; use direct video as the baseline before buying equipment.** If the current KVM passes volume read/write correctly, retain it. If direct control succeeds but the same operation fails through the KVM, investigate that switch's documented DDC/CI mode or bypass its video path. A working picture or EDID emulation alone does not establish DDC/CI command forwarding. KVM manufacturer documentation can distinguish these features; for example [Adder's AV4PRO-DVI manual](https://cdn11.bigcommerce.com/s-hltjsp5jm3/content/pdfs/MAN-AV4PRO-DVI-Adder.pdf) describes a separately configurable Hybrid DDC feature. This is evidence of the distinction, not a recommendation to buy that older DVI product or a claim about this user's switch.

Proposed direct wiring, subject to host capability:

```text
Windows GPU ── DisplayPort ────────────── LG DisplayPort input
Mac ────────── USB-C video + USB ──────── LG USB-C input

Keyboard/mouse ── LG downstream USB ports
Windows ───────── USB data cable ──────── LG USB-B upstream
Mac USB data is carried by the USB-C connection above.
```

LG documents a built-in KVM and USB-C with up to 90 W power delivery on the [model page](https://www.lg.com/us/monitors/lg-49wq95c-w-ultrawide-monitor). Its [owner's manual](https://www.adorama.com/col/productManuals/LG49WQ95CW.pdf), authored by LG and mirrored by Adorama, documents USB upstream selection and KVM controls. Configure the DisplayPort input to the Windows USB-B upstream and USB-C input to the Mac USB-C upstream where those settings are available. Confirm switching behavior on the unit; do not equate USB switching with successful DDC input switching. Power delivery may not replace the Mac's charger under every workload.

For a Mac with a suitable video-capable USB-C/Thunderbolt port, use a full-featured USB-C cable supporting display video, not a charge-only cable. Direct USB-C-to-DisplayPort is another test option if the LG USB-C input is unavailable; the monitor has only one DisplayPort input, so allocate inputs accordingly. HDMI remains a valid candidate, particularly on Windows; its Mac DDC support depends on the specific hardware/backend. Do not promise a refresh rate until the Mac/GPU, cable, color mode, and full path have been tested at 5120×1440.

Alternative: keep an external switch for keyboard/mouse USB only and connect video directly, if its USB switching can operate independently. This removes that switch from the display-control path but may require separate input switching. Standard DDC travels with the display connection; a separate USB data cable does not automatically repair DDC blocked in a video KVM.

If retaining or replacing a video KVM, require explicit DDC/CI read/write forwarding for the selected host, alongside the required resolution/refresh/audio support. “DDC,” “EDID,” and “EDID emulation” marketing alone are insufficient. Validate behavior after switching away and back; do not assume inactive hosts can control the monitor. The app should discard writes queued before a switch, reacquire the connection, and re-read actual volume when reachable. A generic DDC failure cannot identify a KVM as the cause without a direct-vs-switched comparison.

Acceptance adds: current KVM versus direct connection on the same host/input; HDMI versus DisplayPort where practical; host switch and return; audio follows the intended host; optional monitor-built-in KVM and PBP. Prefer single-input mode for the first control test, then validate PBP's selected audio source separately.

## Switching workflow: retain the external button or validate an app replacement

Convenient switching is now a product requirement. Keep the external KVM as the baseline until the replacement passes hardware acceptance. Speaker control remains the original objective; input/USB switching is a conditional first-release feature, with its own feasibility gate rather than an assumed benefit of DDC volume support.

### Proposed built-in KVM experience

- Run the Electron application on both computers. Each panel has an explicitly named destination: “Switch to Windows” or “Switch to Mac,” plus the same configurable shortcut on both systems.
- Keep video direct (Windows DisplayPort, Mac USB-C if supported) and configure the LG USB upstream assignments once. The current host sends a validated input command to the other host's input; the monitor must then move the USB keyboard/mouse to the target host as verified during setup.
- Do not require the inactive host to send the first command. After switching, the newly active host's app handles the return command through its own now-active connection. This avoids assuming inactive-input DDC access. Still test both directions explicitly.
- Optional physical control: a programmable USB HID button connected through the LG hub can invoke the shortcut on whichever computer currently receives that hub. This is a proposed integration to validate, not a purchase recommendation or a guarantee of pre-login support. The existing external KVM's remote button may be proprietary and cannot be assumed reusable.
- Debounce one press into one transition. Ignore held-key repeat and stale key events around USB reattachment; require release/new press before another switch. Destination buttons use configured inputs rather than a guessed toggle based on cached state.
- Display “Switch requested” before the source loses its video connection. The source cannot infer success solely from disconnection or API success. During setup, require visual confirmation, keyboard/mouse operation, and audio checks on the destination. Do not blindly retry after handing off the connection.
- Keep the monitor joystick or external KVM available as fallback when an app is stopped, the active host is asleep/hung, a login screen is displayed, or USB routing fails. Software shortcuts do not guarantee the independence of a hardware KVM button. No network coordinator is required for the normal two-app handoff.

### Protocol feasibility

Test standard input-select VCP `0x60` with verified per-input values. If it fails, investigate only model-supported alternatives. [BetterDisplay's maintainer guide](https://betterdisplay.pro/guide/faq/general/input-switch-back/) documents an LG alternate transport plus alternate input command and explicitly separates video switching from USB routing. Generic LG example values are not a validated port map for the 49WQ95C-W.

Windows may require a raw-I2C backend for an LG alternate protocol. The [lg-input-switch project](https://github.com/meer-cha/lg-input-switch) demonstrates NVAPI raw I2C on a different LG model, the 45GX950A-B, using NVIDIA hardware. The attached Windows host's RTX 3060 Ti makes this a possible investigation path, not established 49WQ95C-W compatibility. Preserve license constraints if reusing code. Do not substitute commands from that monitor without validating this model's protocol. Mac alternate addressing must likewise be supported by the chosen helper.

LG's [manual](https://www.adorama.com/col/productManuals/LG49WQ95CW.pdf) documents per-video-input USB upstream assignments and a separate KVM action whose availability depends on PBP/PIP mode. Start with normal single-input/full-screen mode and assigned USB upstreams. Do not assume the PBP-specific KVM action is the API required for normal computer handoff. If USB does not follow the input and no validated USB-routing control exists, this setup does not replace the external KVM.

### Replacement acceptance

1. Read and change hardware speaker volume on each intended direct connection.
2. From Windows, switch video to Mac; verify keyboard, mouse, and intended audio output work there.
3. From the Mac, switch back; verify the same on Windows.
4. Repeat at least 20 round trips with the real peripherals, without manual USB correction or unintended double switching. Record measured switch/USB-ready time; use a provisional usability target of at most five seconds on awake hosts, to be revised after measurement.
5. Test the optional physical button on both hosts, app restart, and sleep/wake. Document manual recovery for stopped/hung hosts and pre-login conditions.

If both directions and USB follow fail acceptance, retain the external KVM and focus the application on speaker control through that path. Supporting the existing KVM button or controlling the external KVM itself requires its model and a documented control interface. Do not replace the external switch based on video-only success.

Allow an additional 1–3 engineering days for the switching feasibility investigation. Implementation estimates for input/button integration follow the results; undocumented LG/GPU paths can exceed this allowance.

## Research conclusions

- LG's own [software guide](https://www.lg.com/content/dam/channel/wcms/it/supporto/guide-soluzioni/download/dual-controller-guide-sw.pdf) describes OnScreen Control volume adjustment for supported models. Its [current support guide](https://www.lg.com/us/support/help-library/lg-monitor-how-to-install-onscreen-control-and-use-its-features--20155115803113) documents connection limitations. Try the model-appropriate LG software as an initial baseline; documentation alone does not establish support for this monitor.
- Windows has native [DDC/CI read](https://learn.microsoft.com/en-us/windows/win32/api/lowlevelmonitorconfigurationapi/nf-lowlevelmonitorconfigurationapi-getvcpfeatureandvcpfeaturereply) and [write](https://learn.microsoft.com/en-us/windows/win32/api/lowlevelmonitorconfigurationapi/nf-lowlevelmonitorconfigurationapi-setvcpfeature) APIs in Dxva2. Microsoft explicitly recommends physical validation because implementations differ.
- [MonitorControl](https://github.com/MonitorControl/MonitorControl) demonstrates hardware volume controls and keyboard integration on macOS. [m1ddc](https://github.com/waydabber/m1ddc) provides an Apple Silicon reference, including selected built-in HDMI paths. These are feasibility evidence, not guarantees for this LG model.
- A successful control command does not route sound to the monitor. OS audio output selection and monitor volume are separate concerns.

See [monitor-control-research.md](monitor-control-research.md) for protocol details, platform limitations, and primary sources.

## Scope

### Shipped (through v0.4.0)

1. Hardware volume (`VCP 0x62`), brightness (`VCP 0x10`), and contrast (`VCP 0x12`) sliders with customizable fine/large/shortcut steps, presets, arrow keys, and mouse wheel support on Windows and macOS Apple Silicon.
2. Hardware mute/unmute (`VCP 0x8D`) on both Windows and macOS `m1ddc`, and standby/power (`VCP 0xD6`) on Windows (automatically disabled with explanation on macOS `m1ddc`).
3. Input switching (`VCP 0x60`) for DisplayPort 1 (`15`), DisplayPort 2 (`16`), HDMI 1 (`17`), and USB-C (`18`) with show/hide toggles and custom labels (up to 24 characters).
4. System volume sync with alignment policy (lower volume wins, both mute if either is muted): bidirectional listener on Windows; output polling + `mac-media-keys` Swift helper fallback on macOS.
5. Customizable global shortcuts (Volume/Brightness Up/Down + automatic `+Shift` fine-step variants) with conflict reporting and live footer hints.
6. Side-rail navigation: **Monitor** (`All`, `Audio`, `Picture`, `Inputs` tabs + **Monitor settings**), **Gaming** (**Windows key lock**, Windows), **Keyboard** (**Layout fix**, Windows & macOS), and **Settings** (`General`, `About`).
7. System tray integration, single-instance lock, theme toggle (**System**, **Light**, **Dark**), launch at login aligned with OS state, start in tray, legacy `Monitron` / `monitron` settings migration, and diagnostics (**Config folder**, **Copy diagnostics**, `npm run probe`).

### Later, separately validated features

- Standby/power (`0xD6`) on macOS (not currently exposed through `m1ddc`).
- Automated KVM / USB handoff acceptance and dedicated two-host switch shortcut/button workflow (beyond manual `VCP 0x60` port switching).
- Brightness keys on the Mac keyboard.
- Picture-by-picture audio source, KVM, or proprietary LG settings only after their protocols are established for the exact model.
- Developer ID signing / notarization (macOS) and code signing (Windows).

User-triggered switching is conditional on validation. The intended release does not perform autonomous input switching, startup volume restoration, firmware changes, or factory resets. One exception, decided 2026-12-26: when system volume sync starts, the lower of the monitor and system volumes is applied to both, and both are muted if either is. Starting sync therefore never makes either side louder. No cloud account or network service is required.

## User experience

The desktop window uses a left side rail (**Monitor**, **Gaming** on Windows, **Keyboard**, **Settings**) with a 400 px content area (460×720 total), segmented category tabs inside **Monitor** (`All`, `Audio`, `Picture`, `Inputs`), and compact settings panes inside **Monitor settings** and **App settings**.

Design principles kept from the original plan:

- Display identity should include a user alias and enough connection detail to distinguish identical models. Treat EDID serials as optional; they can be absent or duplicated.
- Slider movement gives immediate pending feedback. Mark the setting confirmed only after readback when available. Unconfirmed input/standby changes show as requested.
- Distinct states: connecting/checking, connected, pending, disconnected, control unavailable, command failed, and unconfirmed/write-only. Never leave a stale slider looking connected.
- Diagnostics show monitor identity, backend, supported features, runtime details, and config folder access.
- Default shortcuts use explicit modifier combinations. Global shortcuts stay off until enabled by the user.
- Do not change audio output silently.

## Architecture

Implemented direction: one Electron UI (vanilla JavaScript) and main-process controller (`src/monitor-controller.js`, `src/backend.js`) with platform-specific monitor-control and background keyboard helpers. TypeScript, shared protocol fixtures, and a versioned multi-monitor compatibility-profile format remain optional future improvements.

| Layer | Windows | macOS (Apple Silicon) |
|---|---|---|
| UI and desktop lifecycle | Electron window & tray (`src/main.js`, `src/index.html`, `src/renderer.js`, `src/style.css`, `src/preload.js`) | Same shared Electron UI and tray |
| Monitor controller & policy | `src/monitor-controller.js`, `src/operations.js`, `src/backend.js`, `src/errors.js` | Same shared controller and backend contract |
| Monitor transport | PowerShell DDC/CI script using `Dxva2.dll` (`src/windows.js`, `scripts/windows-volume.ps1`, `src/powershell.js`) | Bundled `vendor/m1ddc` binary via `src/macos.js` |
| System volume sync / media keys | `scripts/windows-audio-listener.ps1` via `src/sync.js` | `osascript` polling + `scripts/mac-media-keys.swift` CGEvent tap via `src/sync.js` |
| Background keyboard helpers | `src/windows-helper.js`, `src/win-key-lock.js`, `src/layout-fix.js` driving `scripts/windows-key-lock.{ps1,cs}`, `scripts/windows-layout-fix.{ps1,cs}`, `scripts/windows-layout-decider.cs`, `scripts/windows-typing-buffer.cs`, `scripts/windows-foreground.cs` | `src/windows-helper.js`, `src/layout-fix.js` driving compiled `scripts/mac-layout-fix` (`mac-layout-fix.swift`, `mac-input-sources.swift`, `mac-layout-decider.swift`, `mac-typing-buffer.swift`) |
| Persistent data | `userData/settings.json` via `src/settings.js` (with legacy `Monitron` migration) | Same schema and migration logic |

Electron shares the interface and application logic but carries a larger runtime than native shells. Fully native UIs remain an alternative if footprint becomes the deciding requirement. Electron provides a [Tray API](https://www.electronjs.org/docs/latest/api/tray); hardware control remains OS-specific. Bundled/compiled helpers run out-of-process to isolate stalled calls and avoid Electron native-module ABI rebuild coupling ([native-module documentation](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)). Helpers are launched directly with argument arrays, no shell interpolation, and communicate over stdin/stdout line protocols. Node access stays out of the renderer behind a narrow preload IPC interface (`src/preload.js`).

macOS low-level DDC (`m1ddc`) uses private `IOAVService` interfaces. It is isolated in `vendor/m1ddc/` at a pinned revision (`7339ceebb03f691b1eaeb8471dca301d215d19c8`) with its MIT license preserved. macOS arm64 builds are currently signed ad hoc (`"identity": "-"`, `appId: "local.deskkit.app"`, `hardenedRuntime: false`) so TCC/privacy permissions match DeskKit rather than Electron; they are not notarized. Windows binaries are currently unsigned.

```mermaid
flowchart TD
    UI[Electron window, side rail, tray and shortcuts] --> Controller[Main process: monitor controller & backend]
    UI --> KeyHelpers[Background helper manager: windows-helper.js]
    Controller --> WindowsDDC[Windows helper: Dxva2 / windows-volume.ps1]
    Controller --> MacDDC[macOS arm64 helper: m1ddc]
    Sync[OS audio sync: src/sync.js] --> Controller
    Sync --> WinAudio[windows-audio-listener.ps1]
    Sync --> MacMedia[osascript polling + mac-media-keys]
    KeyHelpers --> WinKey[Windows key lock helper]
    KeyHelpers --> LayoutFix[Layout fix helper: Windows C# / macOS Swift]
    WindowsDDC --> LG[LG monitor over display connection]
    MacDDC --> LG
    Settings[userData/settings.json via src/settings.js] --> Controller
    Settings --> KeyHelpers
```

### Backend contract

Keep raw transport operations internal. `src/backend.js` validates requests via `src/operations.js` and exposes a single `execute(request)` contract across `volume`, `brightness`, `contrast`, `input`, and `power` (with `read`, `set`, `mute`, and `unmute` operations). Results normalize to `{ current, maximum, requested, muted, confirmed }`, distinguishing unsupported features, invalid replies, unconfirmed writes (`current === null` after input/power switch), and sanitized user-facing errors.

### Control policy

- Read/write `VCP 0x62` (volume), `0x10` (brightness), and `0x12` (contrast) as 0–100 levels, validating reported maximums and retrying transient DDC/CI errors and glitched readbacks.
- Probe/control mute `VCP 0x8D` (`1` mute, `2` unmute) on both Windows and macOS `m1ddc`, and standby/power `VCP 0xD6` (`4` standby) on Windows only (keep power disabled on macOS `m1ddc`).
- Serialize operations per feature in `src/monitor-controller.js`, merging bursts of rapid changes so only the latest target is written.
- Treat `input` and `power` switches as unconfirmed when the monitor stops answering after handoff; do not blindly retry input switches.
- Keep system-volume sync alignment non-amplifying: when sync starts, the lower volume wins and both sides mute if either is muted.
- Control only explicitly allowlisted VCP features. The production UI does not expose arbitrary VCP writes.

## Delivery milestones and exit criteria

### 1. Hardware feasibility: complete for core DDC/CI controls

Volume (`0x62`), mute (`0x8D`), brightness (`0x10`), contrast (`0x12`), and input switching (`0x60`) are implemented on both Windows and macOS Apple Silicon; standby/power (`0xD6`) is implemented on Windows.

### 2. Backends and resilience: complete (v0.4.0)

Unified backend contract (`src/backend.js`), serialized burst controller (`src/monitor-controller.js`), OS audio sync (`src/sync.js`), background keyboard helper lifecycle (`src/windows-helper.js`), and error sanitization (`src/errors.js`) are shipped with unit and integration tests.

### 3. Desktop UI: complete (v0.4.0)

Side-rail sections (**Monitor**, **Gaming**, **Keyboard**, **Settings**), category tabs, customizable steps/ports/shortcuts, themes, tray integration, launch at login, and diagnostics export are shipped.

### 4. Packaging and acceptance: in progress

`electron-builder` targets are configured for Windows (`nsis`, `portable`) and macOS arm64 (`dmg` with ad-hoc signing as `local.deskkit.app`). Remaining acceptance: signed/notarized distribution (if desired), KVM/USB handoff round-trip testing, and re-verification on any future M4/M5 Mac replacement.

## Verification strategy

- Automated `node:test` suite (**262 tests**: 258 pass on Windows; 4 POSIX-shell macOS sync tests skip on Windows) covering backend, controller, operations, errors, settings/migration, shortcuts, volume/level controls, renderer/UI, preload, Windows helper lifecycle, Windows key lock, typing buffer, and layout decider (Windows C# and macOS Swift harnesses).
- Manual real-keystroke harnesses for Layout fix:
  - Windows: `tests/manual/layout-fix-window.ps1` and `tests/manual/layout-fix-trace.ps1`.
  - macOS: `tests/manual/mac-layout-fix-check.sh`.
- Read-only Windows DDC/CI probe: `npm run probe`.
- Hardware acceptance still to complete: direct vs KCEVE KVM comparison, bidirectional host switch + USB handoff (20 round trips), sleep/wake and unplug/replug matrix, and future M4/M5 Mac validation.

## Decisions still requiring hardware information

1. Monitor firmware and regional suffix if needed; the model is confirmed as LG 49WQ95C-W.
2. Confirm host-to-port mapping for the reported HDMI/DisplayPort wiring and the external KVM brand/model and settings. Its remote-button workflow must be preserved or replaced with a verified app/shortcut/button workflow.
3. Exact M1 Mac model and macOS version for the test record; exact M4/M5 replacement and OS when selected. Intel support is outside first-release scope.
4. App-controlled computer switching (with USB handoff) remains a conditional workflow pending hardware acceptance. Whether macOS `0x8D` mute, `0xD6` standby/power, or Mac keyboard brightness keys should be added remains open.

Execution order: keep validating the current Windows and M1 macOS paths, then prove app-triggered input and USB handoff before considering replacement of the KCEVE. Re-run connection acceptance on the chosen M4/M5 replacement: arm64 support is a design target, not a guarantee that every future port/OS behaves identically. Store device bindings per machine, re-discover the monitor during migration, and copy preferences without copying stale handles or applying cached volume on first launch.
