# Prompt notifications

Get a desktop notification and/or hear a sound when a prompt finishes, so you can step away from DSH without missing the result. The plugin watches DSH's own live Session status and fires once when a running prompt becomes idle. Failed prompts are reported separately.

In the Windows desktop app it can also show **live taskbar status** at the Windows 11 running-pill location under the DeepSeek Harness taskbar icon: a softly glowing blue pill with a slight breathing effect while work is running, an amber pill when approval is needed, a red pill for errors or blocked work, or a green pill of the same shape when a task completes. The status is shown whether DSH is focused or in the background. There is no status card, no badge icon, and no scrolling progress line.

## Where to configure it

Open **Settings → General → Notifications**, then adjust **Prompt notifications**. All choices are saved to the Host profile and shared by every DSH page that uses the same profile.

## Options

| Option | Default | What it does |
|---|---|---|
| Prompt notifications | On | Master switch for prompt-finished alerts and the taskbar overlay. |
| Desktop notification | On | Sends a native system notification with the Session name. The first use requires permission; the settings row shows **Allow** while permission is waiting, and explains the blocked state when permission is denied. |
| Sound | On | Plays a synthesized chime through the browser audio output. |
| Sound style | Soft chime | Chooses between **Soft chime**, **Bright bell**, and **Low ping**. |
| Only when DSH is in the background | On | Skips desktop notifications while the DSH window is focused and visible. Sound follows the next option. |
| Play sound while DSH is focused | On | Keeps the sound even when **Only when DSH is in the background** is on. The desktop notification stays muted while DSH is focused. |
| Notify when a prompt fails | On | Shows a separate desktop/sound notification when a prompt fails. When off, the red taskbar overlay pill is still shown. |
| Taskbar overlay | On | Replaces the Windows running pill under the DSH taskbar icon with the live status, whether DSH is focused or in the background. Windows 11 desktop app only. |

**Send test** previews the currently selected notification types immediately, without waiting for a prompt. It respects the type switches and ignores the background-only filter, so a preview works while DSH is focused. The desktop switch also needs permission. The taskbar overlay is exercised by real task activity; its states are shown in the settings preview.

## Taskbar overlay

The status is drawn at the **Windows 11 active-app taskbar pill** location underneath DeepSeek Harness's icon — centered under the icon, 3 logical px tall with a 5 px bottom margin, scaled for the display DPI. Windows itself draws the normal focused/unfocused running pill there and exposes no public API to recolor or replace it, so the helper uses a tiny click-through, non-activating layered window positioned over that pill: it samples the taskbar button background, covers the system pill with a matching capsule, and paints the status in its place. The taskbar icon remains interactive, and the overlay never takes focus or appears in Alt+Tab.

| State | When it appears | Taskbar pill |
|---|---|---|
| Running / Thinking | A top-level Session is working | Blue pill with a slight breathing glow (10 frames, 2 s loop); the pill never scrolls or moves |
| Awaiting Approval / Prompting | An approval or Session question is waiting for you | Amber pill |
| Blocked / Build Error | The last turn ended with an error, was blocked, or reached the output limit | Red pill |
| Task Completed | A turn completed normally | Green pill (same shape as the other pills); clears when DSH regains focus, a new run starts, or the overlay is turned off |

Only a normal turn completion earns the green pill. A cancelled, interrupted, or forked turn is neutral and does not show a finished indicator; an error, blocked turn, or output-limited turn shows the red pill with a short reason in the hover tooltip. This is stricter than DSH's completion reminder, which only distinguishes execution errors.

Running, awaiting, and error statuses are shown both when DSH is focused and when it is in the background. When the status is idle, or **Taskbar overlay** (or the **Prompt notifications** master switch) is off, the overlay is hidden and the normal Windows taskbar pill returns. The **Taskbar overlay** switch and the four-state preview are in **Settings → General → Notifications**.

The green completion pill stays on the taskbar while you are away. When you bring focus back to DSH, the green pill is removed again (and does not replay when you switch away). Starting a new run in any Session also clears previous finished indicators, and turning the overlay off discards finished alerts so re-enabling it does not replay them. Red error pills stay until new task activity starts or the overlay is turned off. Running and awaiting statuses persist until the work changes.

When several Sessions are active, the order is **awaiting → error → running → completed**. The hover tooltip names the highest-priority Session and includes the state and detail, plus **+N more** when other Sessions share that state. Subagent Sessions and hidden side conversations are ignored.

Approval details use the requester's reason or tool name; question details use the question text. The overlay does not answer approvals or questions. Open the named Session in DSH's sidebar to answer its approval or question, where the full decision and any persistence options remain available.

## Behavior and limits

- Notifications are delivered for top-level Sessions, not for internal subagent Sessions. Each prompt is reported once when it finishes; queued work that keeps the Session running delays the alert until the run is idle.
- By default, desktop alerts are skipped while the DSH window is focused and visible. Turn off **Only when DSH is in the background** to show desktop alerts while you are looking at DSH.
- **Play sound while DSH is focused** is on by default, so the chime still plays when you are inside the app while background-only alerts are enabled. Turn it off to keep both desktop and sound alerts silent while DSH is focused.
- Stopping a prompt yourself can still trigger the sound (when **Play sound while DSH is focused** is on) or a desktop notification if focused alerts are enabled. DSH does not expose a cancellation reason to this plugin, so a stopped prompt may be reported as finished.
- DSH must remain open, including when its window is in the background. Notifications are not persisted or replayed after DSH restarts.
- Desktop notifications use the browser Notification API. In Desktop they use the system notification center; in a web browser they require permission for the DSH origin. Selecting a desktop notification focuses DSH and opens its Session. The plugin keeps native notification sound silent and plays its own sound only when **Sound** is enabled.
- A failed save shows an inline error and leaves the previous accepted value visible.
- The taskbar overlay requires **Windows 11** and the **DSH desktop app**. It is inactive in a web browser, in plain `dsh web` Hosts, and on macOS or Linux; all other notification features keep working there. The settings preview still shows the four overlay styles.
- The taskbar overlay is gated by both the **Prompt notifications** master switch and its own **Taskbar overlay** switch. When either is off, the Host stops the companion and discards finished alerts.
- The overlay uses a small companion process compiled against the built-in .NET Framework 4.x runtime on Windows 11. The Host starts it on demand and stops it when the plugin unloads or either switch is turned off. It does not modify the DSH installation, require administrator rights, or make network requests. It locates the DSH main window by Electron window class and the `DeepSeek Harness` title, and requires it to belong to the Host's parent Electron process when a parent PID is available (manual runs use title/class matching).
- The companion locates DSH's taskbar button with Windows UI Automation (matching the button name containing `DeepSeek Harness`) and reads its physical screen rectangle and scale. It hides the overlay whenever the taskbar button is missing or off-screen, when the taskbar is hidden, or when a foreground full-screen/topmost window covers the pill area — for example in a full-screen app or when DSH is hidden to the tray. The click-through window only covers the small pill area so the rest of the icon remains hoverable and clickable. It reports DSH foreground transitions to the Host so a completed green pill is acknowledged when focus returns to DSH.
- The Host stages the companion executable in the current user's local temp directory before launching it. Windows can deny taskbar overlay/tooltip calls when the helper runs directly from a linked or redirected workspace drive; the staged copy is named from the executable's content hash so rebuilt helpers never collide with a running older copy.
- The companion still uses `ITaskbarList3` for the hover tooltip and to clear any inherited overlay badge/progress state; it never sets a native progress line or badge icon. Taskbar metadata failures are retried with short backoff; a refused clear keeps retrying every 3 seconds so stale taskbar state cannot linger. Repeated failures do not start duplicate helpers. If the companion cannot start, the rest of the plugin keeps working.
- The click-through window is topmost and re-asserts its position and z-order while visible. A heavily customized taskbar that moves or resizes the running indicator away from the standard Windows 11 geometry may place the overlay differently; the standard taskbar is the supported layout.
- An approval or Session-attached question that was already waiting before the plugin activated or reloaded is not discovered retroactively; the overlay shows the Session as running until that interaction resolves. Future approval and Session-question requests are tracked live. Agentless questions that are not tied to a Session are not shown.
- The plugin adds no tools, prompts, custom Session events, or external network requests. Its preferences live in the profile's settings document under the `prompt-notifications` namespace.

## Development

- Run `node --test test/*.test.mjs` for the Client, status fold, and bridge tests.
- Rebuild the native helper with `powershell -NoProfile -ExecutionPolicy Bypass -File native/build.ps1` after editing `native/StatusCompanion.cs` or `native/TaskbarPill.cs`.
- Regenerate the pill overlay sprites and the developer contact sheet with `python scripts/make_assets.py`. The helper loads transparent PNG sprites from `assets/`; the settings key uses CSS pills that mirror the same artwork, so no image data is embedded in the Client bundle.
