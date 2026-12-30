import { createChatGptPasteAdapter } from '../adapters/chatgpt-paste.js'
import { runPasteAsFile } from '../paste-as-file/core.js'

runPasteAsFile(createChatGptPasteAdapter())
