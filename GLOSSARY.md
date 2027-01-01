# DeskKit

Controls the built-in features of one physical monitor from the computers connected to it, alongside sound, keyboard and gaming utilities.

## Language

**Monitor**:
The physical display being controlled. Its own values are the truth, and they can change outside DeskKit.
_Avoid_: Screen, device

**Feature**:
One controllable property of the **Monitor**: volume, brightness, contrast, input or power.
_Avoid_: Control, setting

**Level**:
A **Feature** measured from 0 to 100: volume, brightness or contrast.
_Avoid_: Slider value, percentage

**Setting**:
A saved preference for how DeskKit behaves, as opposed to a **Feature** of the **Monitor**.
_Avoid_: Option, config

**Target**:
The **Level** someone wants the **Monitor** to reach.
_Avoid_: Requested value

**Confirmed value**:
A value the **Monitor** itself has reported. It is unknown after a failed command or an **Input switch**.
_Avoid_: Cached value, last known value

**Step**:
A change to a **Level** relative to where it is now, from a shortcut or a keyboard volume key.
_Avoid_: Increment, nudge

**Burst**:
Changes to one **Level** that arrive before the earlier ones finish and are treated as one change.
_Avoid_: Batch

**System volume**:
The computer's own output volume and mute, separate from the **Monitor**'s.
_Avoid_: OS audio, master volume

**System volume sync**:
Keeping the **Monitor**'s volume and mute equal to the **System volume**. On Windows it applies only while the **Monitor** is the **Output** in use; otherwise the volume control belongs to that other **Output**.
_Avoid_: OS sync, audio sync

**Alignment**:
The first match when **System volume sync** starts. The lower volume wins, and both sides mute if either is muted.
_Avoid_: Initial sync, restore

**Input switch**:
Changing which connected computer the **Monitor** shows, after which that computer may control it.
_Avoid_: Port change, KVM switch

**Audio device**:
An **Output** or **Microphone** the computer can use. DeskKit can switch which one is in use.
_Avoid_: Endpoint, sound card

**Output**:
An **Audio device** that plays sound, such as a headset or the **Monitor**'s speakers.
_Avoid_: Playback device, speaker

**Microphone**:
An **Audio device** that records sound.
_Avoid_: Input (that is an **Input switch**), recording device

**Windows key lock**:
Stopping the chosen Windows keys from reaching the computer. While on it is either armed (waiting for a full-screen app) or blocking.
_Avoid_: Game mode, Win lock

**Layout fix**:
Replacing text typed in the wrong keyboard layout with what those keys mean in the right one, and switching to it. While on it is active, paused, or waiting for permission.
_Avoid_: Auto-correct, language switcher
