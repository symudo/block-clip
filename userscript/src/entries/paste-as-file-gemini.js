import { createGeminiPasteAdapter } from '../adapters/gemini-paste.js'
import { runPasteAsFile } from '../paste-as-file/core.js'

runPasteAsFile(createGeminiPasteAdapter())
