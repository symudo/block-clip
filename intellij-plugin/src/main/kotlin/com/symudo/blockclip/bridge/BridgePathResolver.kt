package com.symudo.blockclip.bridge

import java.nio.file.Path
import java.nio.file.Paths

object BridgePathResolver {
    fun resolveBridgeRoot(env: Map<String, String> = System.getenv()): Path {
        val override = env["BLOCKCLIP_BRIDGE_DIR"]?.trim()
        if (!override.isNullOrEmpty()) {
            return Paths.get(override).toAbsolutePath().normalize()
        }
        val osName = System.getProperty("os.name", "").lowercase()
        val userHome = System.getProperty("user.home", ".")
        if (osName.contains("win")) {
            val localAppData = env["LOCALAPPDATA"]?.trim()
            val base = if (!localAppData.isNullOrEmpty()) Paths.get(localAppData) else Paths.get(userHome, "AppData", "Local")
            return base.resolve("BlockClip").resolve("bridge").toAbsolutePath().normalize()
        }
        return Paths.get(userHome, ".blockclip", "bridge").toAbsolutePath().normalize()
    }
}
