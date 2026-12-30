import { createChatGptZipAdapter } from '../adapters/chatgpt-zip.js'
import { runBlockClipToZip } from '../blockclip-to-zip/core.js'

runBlockClipToZip(createChatGptZipAdapter())
