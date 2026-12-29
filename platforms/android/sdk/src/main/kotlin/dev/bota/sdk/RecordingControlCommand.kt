package dev.bota.sdk

internal enum class RecordingControlCommand(val code: ULong) { Start(1u), Stop(2u), Pause(3u), Resume(4u) }
