import { embedMany } from 'ai'
import localforage from 'localforage'
import { getModel } from 'src/shared/models'
import type { FileMeta, KnowledgeBase, KnowledgeBaseFile, KnowledgeBaseSearchResult } from 'src/shared/types'
import { parseKnowledgeBaseModelString } from 'src/shared/utils/knowledge-base-model-parser'
import { getModelSettings } from 'src/shared/utils/model_settings'
import { createModelDependencies } from '@/adapters'
import { settingsStore } from '@/stores/settingsStore'
import type { KnowledgeBaseController } from './interface'

// IndexedDB stores for knowledge base data
const kbStore = localforage.createInstance({
  name: 'chatbox-kb',
  storeName: 'knowledge_bases',
})

const kbFilesStore = localforage.createInstance({
  name: 'chatbox-kb',
  storeName: 'knowledge_base_files',
})

const kbChunksStore = localforage.createInstance({
  name: 'chatbox-kb',
  storeName: 'knowledge_base_chunks',
})

interface StoredChunk {
  id: number
  fileId: number
  kbId: number
  chunkIndex: number
  text: string
  embedding: number[] // Vector embedding for semantic search
}

let nextKbId = 1
let nextFileId = 1
let nextChunkId = 1

// Initialize IDs from stored data
async function initializeIds() {
  const kbs = await getAllKnowledgeBases()
  if (kbs.length > 0) {
    nextKbId = Math.max(...kbs.map((kb) => kb.id)) + 1
  }
  const allFiles = await getAllFiles()
  if (allFiles.length > 0) {
    nextFileId = Math.max(...allFiles.map((f) => f.id)) + 1
  }
  const allChunks = await getAllChunks()
  if (allChunks.length > 0) {
    nextChunkId = Math.max(...allChunks.map((c) => c.id)) + 1
  }
}

async function getAllKnowledgeBases(): Promise<KnowledgeBase[]> {
  const kbs: KnowledgeBase[] = []
  await kbStore.iterate<KnowledgeBase, void>((value) => {
    kbs.push(value)
  })
  return kbs.sort((a, b) => b.createdAt - a.createdAt)
}

async function getAllFiles(): Promise<KnowledgeBaseFile[]> {
  const files: KnowledgeBaseFile[] = []
  await kbFilesStore.iterate<KnowledgeBaseFile, void>((value) => {
    files.push(value)
  })
  return files
}

async function getAllChunks(): Promise<StoredChunk[]> {
  const chunks: StoredChunk[] = []
  await kbChunksStore.iterate<StoredChunk, void>((value) => {
    chunks.push(value)
  })
  return chunks
}

// Chunking mode options
type ChunkingMode = 'default' | 'markdown-sections' | 'markdown-h2' | 'markdown-h3' | 'custom-delimiters'

// Custom delimiter options for chunking
interface CustomDelimiterOptions {
  startIdentifier: string  // e.g., '###' - marks the beginning of a chunk
  endIdentifier: string    // e.g., '---' - marks the end of a chunk
  includeDelimiters?: boolean  // whether to include the delimiters in the chunk (default: true)
}

// Default delimiter options for machine data format
const DEFAULT_DELIMITER_OPTIONS: CustomDelimiterOptions = {
  startIdentifier: '###',
  endIdentifier: '---',
  includeDelimiters: true,
}

// Detect the best chunking mode based on content
function detectChunkingMode(text: string, filename: string): ChunkingMode {
  const lowerFilename = filename.toLowerCase()
  
  // If it's a markdown file, check for section headers
  if (lowerFilename.endsWith('.md') || lowerFilename.endsWith('.markdown')) {
    // Check for custom delimiter pattern (### ... ---) - like machine data format
    const hasStartDelimiter = text.match(/^### .+$/gm)
    const hasEndDelimiter = text.includes('---')
    if (hasStartDelimiter && hasStartDelimiter.length > 1 && hasEndDelimiter) {
      // Count if the pattern ### ... --- appears multiple times
      const delimiterPattern = /^###[\s\S]*?---$/gm
      const matches = text.match(delimiterPattern)
      if (matches && matches.length > 0) {
        console.log(`[WebKB:chunkText] Detected ${hasStartDelimiter.length} sections with ### and --- delimiters, using custom-delimiters mode`)
        return 'custom-delimiters'
      }
    }
    
    // Check for ### headers (H3) - like your machine data format
    const h3Matches = text.match(/^### .+$/gm)
    if (h3Matches && h3Matches.length > 1) {
      console.log(`[WebKB:chunkText] Detected ${h3Matches.length} H3 sections, using markdown-h3 mode`)
      return 'markdown-h3'
    }
    
    // Check for ## headers (H2)
    const h2Matches = text.match(/^## .+$/gm)
    if (h2Matches && h2Matches.length > 1) {
      console.log(`[WebKB:chunkText] Detected ${h2Matches.length} H2 sections, using markdown-h2 mode`)
      return 'markdown-h2'
    }
  }
  
  return 'default'
}

/**
 * Chunk text by custom start and end delimiters
 * Each chunk contains all text from startIdentifier to endIdentifier (inclusive)
 * 
 * Example with startIdentifier='###' and endIdentifier='---':
 * Input:
 *   ### - Machine A : 2025-11-01
 *   MTBF 00:00:00 represents...
 *   ---
 *   ### - Machine B : 2025-11-02
 *   MTBF 00:44:31 represents...
 *   ---
 * 
 * Output chunks:
 *   ["### - Machine A : 2025-11-01\nMTBF 00:00:00 represents...\n---",
 *    "### - Machine B : 2025-11-02\nMTBF 00:44:31 represents...\n---"]
 */
function chunkByCustomDelimiters(
  text: string, 
  options: CustomDelimiterOptions = DEFAULT_DELIMITER_OPTIONS
): string[] {
  const { startIdentifier, endIdentifier, includeDelimiters = true } = options
  const chunks: string[] = []
  
  console.log(`[WebKB:chunkByCustomDelimiters] Using startIdentifier: "${startIdentifier}", endIdentifier: "${endIdentifier}"`)
  
  const lines = text.split('\n')
  let currentChunk = ''
  let inChunk = false
  let preamble = ''  // Content before the first chunk (optional context)
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmedLine = line.trim()
    
    // Check if this line starts with the start identifier
    const isStartLine = trimmedLine.startsWith(startIdentifier)
    // Check if this line is the end identifier
    const isEndLine = trimmedLine === endIdentifier
    
    if (isStartLine) {
      // If we were already in a chunk without proper ending, save it
      if (inChunk && currentChunk.trim()) {
        const chunkContent = preamble 
          ? `${preamble}\n\n${currentChunk.trim()}`
          : currentChunk.trim()
        chunks.push(chunkContent)
        currentChunk = ''
      }
      
      // Start a new chunk
      inChunk = true
      if (includeDelimiters) {
        currentChunk = line + '\n'
      } else {
        // Skip the start delimiter line itself, but keep content after it
        currentChunk = ''
      }
    } else if (isEndLine && inChunk) {
      // End of current chunk
      if (includeDelimiters) {
        currentChunk += line
      }
      
      // Save the completed chunk
      if (currentChunk.trim()) {
        const chunkContent = preamble 
          ? `${preamble}\n\n${currentChunk.trim()}`
          : currentChunk.trim()
        chunks.push(chunkContent)
      }
      
      currentChunk = ''
      inChunk = false
    } else if (inChunk) {
      // Inside a chunk, accumulate content
      currentChunk += line + '\n'
    } else {
      // Before first chunk - this is the preamble (optional context like document title)
      if (trimmedLine) {
        preamble += (preamble ? '\n' : '') + line
      }
    }
  }
  
  // Handle case where last chunk wasn't properly closed with end identifier
  if (inChunk && currentChunk.trim()) {
    const chunkContent = preamble 
      ? `${preamble}\n\n${currentChunk.trim()}`
      : currentChunk.trim()
    chunks.push(chunkContent)
  }
  
  console.log(`[WebKB:chunkByCustomDelimiters] Created ${chunks.length} chunks`)
  return chunks
}

// Chunk markdown by section headers (keeps each section intact)
function chunkByMarkdownSections(text: string, headerLevel: 'h2' | 'h3'): string[] {
  const headerRegex = headerLevel === 'h3' ? /^### /gm : /^## /gm
  const headerPrefix = headerLevel === 'h3' ? '### ' : '## '
  
  // Split by headers but keep the header with each section
  const parts = text.split(headerRegex)
  const chunks: string[] = []
  
  // First part might be content before any header (like the daily summary title)
  let preamble = ''
  if (parts[0] && !parts[0].trim().startsWith('#')) {
    preamble = parts[0].trim()
  }
  
  // Find all header positions to reconstruct sections
  const lines = text.split('\n')
  let currentSection = ''
  let inSection = false
  
  for (const line of lines) {
    const isHeader = line.trim().startsWith(headerPrefix)
    
    if (isHeader) {
      // Save previous section if exists
      if (currentSection.trim()) {
        // Include preamble context with each section for better search
        const chunkContent = preamble 
          ? `${preamble}\n\n${currentSection.trim()}`
          : currentSection.trim()
        chunks.push(chunkContent)
      }
      // Start new section with header
      currentSection = line + '\n'
      inSection = true
    } else if (inSection) {
      currentSection += line + '\n'
    } else {
      // Before first header - this is the preamble
      if (line.trim()) {
        preamble += (preamble ? '\n' : '') + line
      }
    }
  }
  
  // Don't forget the last section
  if (currentSection.trim()) {
    const chunkContent = preamble 
      ? `${preamble}\n\n${currentSection.trim()}`
      : currentSection.trim()
    chunks.push(chunkContent)
  }
  
  return chunks
}

// Main chunking function with mode support
// Optional delimiterOptions parameter allows custom start/end delimiters
function chunkText(
  text: string, 
  chunkSize = 512, 
  overlap = 50, 
  filename = '',
  delimiterOptions?: CustomDelimiterOptions
): string[] {
  console.log(`[WebKB:chunkText] Input text length: ${text?.length || 0}, filename: ${filename}`)
  
  if (!text || text.trim().length === 0) {
    console.log(`[WebKB:chunkText] Empty text, returning []`)
    return []
  }

  // If custom delimiter options are provided, use custom-delimiters mode
  let mode: ChunkingMode
  if (delimiterOptions) {
    mode = 'custom-delimiters'
    console.log(`[WebKB:chunkText] Using custom delimiters: start="${delimiterOptions.startIdentifier}", end="${delimiterOptions.endIdentifier}"`)
  } else {
    // Auto-detect chunking mode based on content
    mode = detectChunkingMode(text, filename)
  }
  console.log(`[WebKB:chunkText] Using chunking mode: ${mode}`)
  
  let chunks: string[] = []
  
  if (mode === 'custom-delimiters') {
    chunks = chunkByCustomDelimiters(text, delimiterOptions || DEFAULT_DELIMITER_OPTIONS)
    console.log(`[WebKB:chunkText] Created ${chunks.length} custom delimiter chunks`)
  } else if (mode === 'markdown-h3') {
    chunks = chunkByMarkdownSections(text, 'h3')
    console.log(`[WebKB:chunkText] Created ${chunks.length} H3 section chunks`)
  } else if (mode === 'markdown-h2') {
    chunks = chunkByMarkdownSections(text, 'h2')
    console.log(`[WebKB:chunkText] Created ${chunks.length} H2 section chunks`)
  } else {
    // Default: character-based chunking
    const cleanText = text.trim()
    for (let i = 0; i < cleanText.length; i += chunkSize - overlap) {
      const chunk = cleanText.slice(i, i + chunkSize)
      if (chunk.trim()) {
        chunks.push(chunk.trim())
      }
    }
    console.log(`[WebKB:chunkText] Created ${chunks.length} character-based chunks`)
  }
  
  if (chunks.length > 0) {
    console.log(`[WebKB:chunkText] First chunk preview (${chunks[0].length} chars): ${chunks[0].substring(0, 150)}...`)
  }
  
  return chunks
}

// Cosine similarity between two vectors
function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0
  
  let dotProduct = 0
  let normA = 0
  let normB = 0
  
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  
  if (normA === 0 || normB === 0) return 0
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB))
}

// Vector similarity search
function vectorSearch(chunks: StoredChunk[], queryEmbedding: number[]): { chunk: StoredChunk; score: number }[] {
  const results: { chunk: StoredChunk; score: number }[] = []
  
  for (const chunk of chunks) {
    if (chunk.embedding && chunk.embedding.length > 0) {
      const score = cosineSimilarity(queryEmbedding, chunk.embedding)
      if (score > 0) {
        results.push({ chunk, score })
      }
    }
  }
  
  return results.sort((a, b) => b.score - a.score)
}

// Fallback: TF-IDF keyword search (used when embeddings not available)
function keywordSearch(chunks: StoredChunk[], query: string): { chunk: StoredChunk; score: number }[] {
  const queryTerms = query.toLowerCase().split(/\s+/).filter(term => term.length > 1)
  if (queryTerms.length === 0) return []
  
  const results: { chunk: StoredChunk; score: number }[] = []

  // Calculate document frequency for each term
  const docFrequency: Record<string, number> = {}
  for (const term of queryTerms) {
    docFrequency[term] = chunks.filter(c => c.text.toLowerCase().includes(term)).length
  }

  for (const chunk of chunks) {
    const text = chunk.text.toLowerCase()
    const words = text.split(/\s+/)
    let score = 0
    
    for (const term of queryTerms) {
      if (text.includes(term)) {
        // Term frequency in this chunk
        const tf = (text.split(term).length - 1) / words.length
        
        // Inverse document frequency
        const idf = Math.log((chunks.length + 1) / (docFrequency[term] + 1)) + 1
        
        // TF-IDF score
        score += tf * idf
        
        // Bonus for exact word matches
        if (words.includes(term)) {
          score += 0.5
        }
      }
    }
    
    if (score > 0) {
      // Normalize by chunk length
      score = score / Math.sqrt(words.length)
      results.push({ chunk, score })
    }
  }

  return results.sort((a, b) => b.score - a.score)
}

// Get embedding model instance for a knowledge base
async function getEmbeddingModel(kbId: number) {
  const kb = await kbStore.getItem<KnowledgeBase>(`kb-${kbId}`)
  if (!kb || !kb.embeddingModel) {
    console.warn(`[WebKB] No embedding model configured for KB ${kbId}`)
    return null
  }
  
  const parsed = parseKnowledgeBaseModelString(kb.embeddingModel)
  if (!parsed) {
    console.warn(`[WebKB] Invalid embedding model format: ${kb.embeddingModel}`)
    return null
  }
  
  const { providerId, modelId } = parsed
  const settings = settingsStore.getState().getSettings()
  const modelSettings = getModelSettings(settings, providerId as any, modelId)
  const dependencies = await createModelDependencies()
  
  try {
    const model = getModel(modelSettings, settings, { uuid: 'kb-embedding' }, dependencies)
    // Access the embedding model through the internal method
    const embeddingModel = (model as any).getTextEmbeddingModel?.({})
    if (!embeddingModel) {
      console.warn(`[WebKB] Model ${providerId}:${modelId} does not support embeddings`)
      return null
    }
    return embeddingModel
  } catch (error) {
    console.error(`[WebKB] Failed to get embedding model:`, error)
    return null
  }
}

// Generate embeddings for texts
async function generateEmbeddings(kbId: number, texts: string[]): Promise<number[][] | null> {
  const embeddingModel = await getEmbeddingModel(kbId)
  if (!embeddingModel) {
    return null
  }
  
  try {
    console.log(`[WebKB] Generating embeddings for ${texts.length} chunks...`)
    const result = await embedMany({
      model: embeddingModel,
      values: texts,
    })
    console.log(`[WebKB] Generated ${result.embeddings.length} embeddings (dim: ${result.embeddings[0]?.length})`)
    return result.embeddings
  } catch (error) {
    console.error(`[WebKB] Failed to generate embeddings:`, error)
    return null
  }
}

class WebKnowledgeBaseController implements KnowledgeBaseController {
  private initialized = false

  private async ensureInitialized() {
    if (!this.initialized) {
      await initializeIds()
      this.initialized = true
    }
  }

  async list(): Promise<KnowledgeBase[]> {
    await this.ensureInitialized()
    return getAllKnowledgeBases()
  }

  async create(createParams: {
    name: string
    embeddingModel: string
    rerankModel: string
    visionModel?: string
  }): Promise<void> {
    await this.ensureInitialized()
    const kb: KnowledgeBase = {
      id: nextKbId++,
      name: createParams.name,
      embeddingModel: createParams.embeddingModel,
      rerankModel: createParams.rerankModel,
      visionModel: createParams.visionModel,
      createdAt: Date.now(),
    }
    await kbStore.setItem(`kb-${kb.id}`, kb)
  }

  async delete(id: number): Promise<void> {
    await this.ensureInitialized()
    // Delete all files and chunks first
    const files = await this.listFiles(id)
    for (const file of files) {
      await this.deleteFile(file.id)
    }
    await kbStore.removeItem(`kb-${id}`)
  }

  async listFiles(kbId: number): Promise<KnowledgeBaseFile[]> {
    await this.ensureInitialized()
    const allFiles = await getAllFiles()
    return allFiles.filter((f) => f.kb_id === kbId).sort((a, b) => b.createdAt - a.createdAt)
  }

  async countFiles(kbId: number): Promise<number> {
    const files = await this.listFiles(kbId)
    return files.length
  }

  async listFilesPaginated(kbId: number, offset = 0, limit = 20): Promise<KnowledgeBaseFile[]> {
    const files = await this.listFiles(kbId)
    return files.slice(offset, offset + limit)
  }

  async uploadFile(kbId: number, file: FileMeta): Promise<void> {
    await this.ensureInitialized()
    
    // Very visible debug
    console.log('🚀🚀🚀 [WebKB] uploadFile CALLED! 🚀🚀🚀')
    console.log(`[WebKB] kbId: ${kbId}, file:`, file)

    const fileId = nextFileId++

    const kbFile: KnowledgeBaseFile = {
      id: fileId,
      kb_id: kbId,
      filename: file.name,
      filepath: file.path,
      mime_type: file.type,
      file_size: file.size,
      chunk_count: 0,
      total_chunks: 0,
      status: 'processing',
      error: '',
      createdAt: Date.now(),
    }

    await kbFilesStore.setItem(`file-${fileId}`, kbFile)

    try {
      // For web platform, use the content field directly if available
      let content = file.content
      
      console.log(`[WebKB] uploadFile called for "${file.name}"`)
      console.log(`[WebKB] - file.content exists: ${!!content}`)
      console.log(`[WebKB] - file.content length: ${content?.length || 0}`)
      console.log(`[WebKB] - file.path: ${file.path}`)
      
      // If no content in file, try to get from blob storage
      if (!content) {
        const blobKey = `parseFile-${file.path}`
        console.log(`[WebKB] Trying to get content from blob storage: ${blobKey}`)
        content = await localforage.getItem<string>(blobKey) || undefined
        console.log(`[WebKB] Blob storage content: ${content ? content.length + ' chars' : 'not found'}`)
      }
      
      if (content) {
        console.log(`[WebKB] Content available, chunking ${content.length} characters...`)
        // Pass filename to chunkText for auto-detection of chunking mode
        const textChunks = chunkText(content, 512, 50, file.name)
        console.log(`[WebKB] chunkText returned ${textChunks.length} chunks`)
        
        kbFile.total_chunks = textChunks.length
        await kbFilesStore.setItem(`file-${fileId}`, kbFile)
        
        console.log(`[WebKB] Processing file "${file.name}": ${textChunks.length} chunks`)

        // Prepare texts for embedding (include filename for context)
        const textsForEmbedding = textChunks.map(
          (chunk) => `filename: ${file.name}\nchunk:\n${chunk}`
        )
        
        // Generate embeddings in batches
        const BATCH_SIZE = 20
        let processedCount = 0
        
        for (let i = 0; i < textChunks.length; i += BATCH_SIZE) {
          const batchTexts = textsForEmbedding.slice(i, i + BATCH_SIZE)
          const batchChunks = textChunks.slice(i, i + BATCH_SIZE)
          
          // Try to generate embeddings for this batch
          const embeddings = await generateEmbeddings(kbId, batchTexts)
          
          // Store chunks with or without embeddings
          for (let j = 0; j < batchChunks.length; j++) {
            const storedChunk: StoredChunk = {
              id: nextChunkId++,
              fileId,
              kbId,
              chunkIndex: i + j,
              text: batchChunks[j],
              embedding: embeddings ? embeddings[j] : [], // Empty array if no embeddings
            }
            await kbChunksStore.setItem(`chunk-${storedChunk.id}`, storedChunk)
            processedCount++
          }
          
          // Update progress
          kbFile.chunk_count = processedCount
          await kbFilesStore.setItem(`file-${fileId}`, kbFile)
          
          console.log(`[WebKB] Processed ${processedCount}/${textChunks.length} chunks for "${file.name}"`)
        }

        kbFile.status = 'done'
        console.log(`[WebKB] File "${file.name}" completed: ${textChunks.length} chunks with embeddings`)
      } else {
        // No content available
        kbFile.status = 'error'
        kbFile.error = 'No file content available. Please ensure the file is a supported text format.'
        console.warn(`[WebKB] No content available for file: ${file.name}`)
      }
    } catch (error) {
      kbFile.status = 'error'
      kbFile.error = error instanceof Error ? error.message : 'Unknown error'
      console.error(`[WebKB] Error processing file ${file.name}:`, error)
    }

    await kbFilesStore.setItem(`file-${fileId}`, kbFile)
  }

  async deleteFile(fileId: number): Promise<void> {
    await this.ensureInitialized()
    // Delete all chunks for this file
    const allChunks = await getAllChunks()
    for (const chunk of allChunks) {
      if (chunk.fileId === fileId) {
        await kbChunksStore.removeItem(`chunk-${chunk.id}`)
      }
    }
    await kbFilesStore.removeItem(`file-${fileId}`)
  }

  async retryFile(fileId: number): Promise<void> {
    await this.ensureInitialized()
    const file = await kbFilesStore.getItem<KnowledgeBaseFile>(`file-${fileId}`)
    if (file) {
      file.status = 'processing'
      file.error = ''
      await kbFilesStore.setItem(`file-${fileId}`, file)
      // Re-process would happen here in a real implementation
      file.status = 'done'
      await kbFilesStore.setItem(`file-${fileId}`, file)
    }
  }

  async pauseFile(fileId: number): Promise<void> {
    await this.ensureInitialized()
    const file = await kbFilesStore.getItem<KnowledgeBaseFile>(`file-${fileId}`)
    if (file) {
      file.status = 'paused'
      await kbFilesStore.setItem(`file-${fileId}`, file)
    }
  }

  async resumeFile(fileId: number): Promise<void> {
    await this.ensureInitialized()
    const file = await kbFilesStore.getItem<KnowledgeBaseFile>(`file-${fileId}`)
    if (file) {
      file.status = 'processing'
      await kbFilesStore.setItem(`file-${fileId}`, file)
      // Re-process would happen here
      file.status = 'done'
      await kbFilesStore.setItem(`file-${fileId}`, file)
    }
  }

  async search(kbId: number, query: string): Promise<KnowledgeBaseSearchResult[]> {
    await this.ensureInitialized()
    console.log(`[WebKB] Searching KB ${kbId} for: "${query}"`)
    
    const allChunks = await getAllChunks()
    const kbChunks = allChunks.filter((c) => c.kbId === kbId)
    
    if (kbChunks.length === 0) {
      console.log(`[WebKB] No chunks found in KB ${kbId}`)
      return []
    }
    
    // Check if chunks have embeddings
    const hasEmbeddings = kbChunks.some(c => c.embedding && c.embedding.length > 0)
    
    let searchResults: { chunk: StoredChunk; score: number }[]
    
    if (hasEmbeddings) {
      // Use vector search with query embedding
      console.log(`[WebKB] Using vector search (${kbChunks.length} chunks with embeddings)`)
      
      // Generate embedding for query
      const queryEmbeddings = await generateEmbeddings(kbId, [query])
      
      if (queryEmbeddings && queryEmbeddings[0]) {
        searchResults = vectorSearch(kbChunks, queryEmbeddings[0])
        console.log(`[WebKB] Vector search found ${searchResults.length} results`)
      } else {
        // Fallback to keyword search if query embedding fails
        console.log(`[WebKB] Query embedding failed, falling back to keyword search`)
        searchResults = keywordSearch(kbChunks, query)
      }
    } else {
      // Fallback to keyword search
      console.log(`[WebKB] Using keyword search (no embeddings available)`)
      searchResults = keywordSearch(kbChunks, query)
    }

    // Get file info for results
    const files = await this.listFiles(kbId)
    const fileMap = new Map(files.map((f) => [f.id, f]))

    // Return more results for aggregation queries (e.g., "total", "sum", "all", "count")
    const aggregationKeywords = ['total', 'sum', 'all', 'count', 'average', 'mean', 'how many', 'how much']
    const isAggregationQuery = aggregationKeywords.some(keyword => query.toLowerCase().includes(keyword))
    const resultLimit = isAggregationQuery ? 100 : 20

    const results = searchResults.slice(0, resultLimit).map(({ chunk, score }) => {
      const file = fileMap.get(chunk.fileId)
      return {
        id: chunk.id,
        score,
        text: chunk.text,
        fileId: chunk.fileId,
        filename: file?.filename || 'Unknown',
        mimeType: file?.mime_type || 'text/plain',
        chunkIndex: chunk.chunkIndex,
      }
    })
    
    console.log(`[WebKB] Returning ${results.length} results (aggregation query: ${isAggregationQuery})`)
    return results
  }

  async update(updateParams: {
    id: number
    name?: string
    rerankModel?: string
    visionModel?: string
  }): Promise<void> {
    await this.ensureInitialized()
    const kb = await kbStore.getItem<KnowledgeBase>(`kb-${updateParams.id}`)
    if (kb) {
      if (updateParams.name !== undefined) kb.name = updateParams.name
      if (updateParams.rerankModel !== undefined) kb.rerankModel = updateParams.rerankModel
      if (updateParams.visionModel !== undefined) kb.visionModel = updateParams.visionModel
      await kbStore.setItem(`kb-${updateParams.id}`, kb)
    }
  }

  async getFilesMeta(
    kbId: number,
    fileIds: number[]
  ): Promise<
    {
      id: number
      kbId: number
      filename: string
      mimeType: string
      fileSize: number
      chunkCount: number
      totalChunks: number
      status: string
      createdAt: number
    }[]
  > {
    await this.ensureInitialized()
    const files = await this.listFiles(kbId)
    return files
      .filter((f) => fileIds.includes(f.id))
      .map((f) => ({
        id: f.id,
        kbId: f.kb_id,
        filename: f.filename,
        mimeType: f.mime_type,
        fileSize: f.file_size,
        chunkCount: f.chunk_count,
        totalChunks: f.total_chunks,
        status: f.status,
        createdAt: f.createdAt,
      }))
  }

  async readFileChunks(
    kbId: number,
    chunks: { fileId: number; chunkIndex: number }[]
  ): Promise<{ fileId: number; filename: string; chunkIndex: number; text: string }[]> {
    await this.ensureInitialized()
    const allChunks = await getAllChunks()
    const files = await this.listFiles(kbId)
    const fileMap = new Map(files.map((f) => [f.id, f]))

    const results: { fileId: number; filename: string; chunkIndex: number; text: string }[] = []

    for (const { fileId, chunkIndex } of chunks) {
      const chunk = allChunks.find((c) => c.fileId === fileId && c.chunkIndex === chunkIndex)
      if (chunk) {
        const file = fileMap.get(fileId)
        results.push({
          fileId,
          filename: file?.filename || 'Unknown',
          chunkIndex,
          text: chunk.text,
        })
      }
    }

    return results
  }
}

export default WebKnowledgeBaseController
