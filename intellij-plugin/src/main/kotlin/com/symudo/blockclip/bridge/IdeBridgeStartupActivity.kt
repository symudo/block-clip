package com.symudo.blockclip.bridge

import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity

class IdeBridgeStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        IdeBridgeService.getInstance(project).startIfEnabled()
    }
}
