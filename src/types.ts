export type Page = 'review' | 'inbox' | 'library' | 'history' | 'settings'
export type Rating = 'again' | 'hard' | 'good' | 'easy'
export type Tool = 'select' | 'pen' | 'highlighter' | 'text' | 'arrow' | 'rect' | 'ellipse' | 'mask' | 'eraser'
export type QuestionType = 'fill-blank' | 'choice' | 'short-answer'

export type ChoiceOption = {
  id: string
  label: string
  text: string
}

export type ChoiceContent = {
  mode: 'single' | 'multiple'
  options: ChoiceOption[]
  correctOptionIds: string[]
}

export type FillBlankContent = {
  blanks: Array<{ id: string; answer: string }>
}

export type ShortAnswerContent = {
  keyPoints: string[]
}

export type RecognitionState = {
  status: 'idle' | 'processing' | 'done' | 'error'
  confidence?: number
  reviewed: boolean
  message?: string
  provider?: 'local' | 'deepseek'
  model?: string
  recognizedAt?: string
}

export type Annotation = {
  id: string
  tool: Exclude<Tool, 'select' | 'eraser'>
  color: string
  width: number
  points: number[]
  text?: string
  fontSize?: number
  opacity?: number
  coordinateSpace?: 'source'
}

export type ImageAsset = {
  id: string
  name: string
  dataUrl: string
  rotation: number
  crop?: { x: number; y: number; width: number; height: number }
  annotations: Annotation[]
  editorVersion?: 2
  sourceWidth?: number
  sourceHeight?: number
  recognizedText?: string
  recognizedAt?: string
  /** Derived local pointer for fetching the exact original, not an editable field. */
  cloudAssetHash?: string
}

export type ReviewSettings = {
  mode: 'adaptive' | 'custom'
  intervals: Record<Rating, number>
}

export type Schedule = {
  due: string
  stability: number
  difficulty: number
  reps: number
  lapses: number
  lastReview?: string
}

export type QuestionDiagram = { imageId: string; x: number; y: number; width: number; height: number; caption: string }
export type Mistake = {
  id: string
  status: 'inbox' | 'ready' | 'trashed'
  exam: string
  subject: string
  chapter: string
  question: string
  questionType: QuestionType
  answer: string
  choice?: ChoiceContent
  fillBlank?: FillBlankContent
  shortAnswer?: ShortAnswerContent
  recognition?: RecognitionState
  diagrams?: QuestionDiagram[]
  cause: string
  note: string
  tags: string[]
  images: ImageAsset[]
  createdAt: string
  updatedAt: string
  deletedAt?: string
  schedule: Schedule
}

export type Review = {
  id: string
  mistakeId: string
  rating: Rating
  answerText: string
  reviewedAt: string
  durationSeconds: number
  before: Schedule
  after: Schedule
}

export type Taxonomy = {
  exams: Array<{ name: string; subjects: Array<{ name: string; chapters: string[] }> }>
}

export type Notebook = {
  version: 1
  items: Mistake[]
  reviews: Review[]
  taxonomy: Taxonomy
  reviewSettings: ReviewSettings
  workspaceName: string
  workspacePath?: string
  workspaceUpdatedAt?: string
  /** Local-only coordination; developer credentials are never stored here. */
  sync?: import('./sync/model').SyncState
  /** Optional client-direct sync; only public connection data, never credentials. */
  byoc?: import('./sync/byoc/model').DirectState
  feishuConnection?: import('./sync/byoc/protocol').ConnectionInfo
  localByocSpaces?: Record<string, Omit<Notebook, 'localSyncSpaces' | 'localByocSpaces'>>
  /** Locally archived account/library partitions; never part of a cloud payload or ordinary export. */
  localSyncSpaces?: Record<string, Omit<Notebook, 'localSyncSpaces'>>
}
