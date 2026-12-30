import { createGeminiZipAdapter } from '../adapters/gemini-zip.js'
import { runBlockClipToZip } from '../blockclip-to-zip/core.js'

runBlockClipToZip(createGeminiZipAdapter())
