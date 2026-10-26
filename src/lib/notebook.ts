import type { Annotation, ImageAsset, Mistake, Notebook, Rating, Review, Schedule, Taxonomy } from '../types'
import { normalizeMistakeType } from './question-types'
import { validateSyncState } from '../sync/model'
import { validateDirectState } from '../sync/byoc/model'
import { parseConnectionInfo } from '../sync/byoc/protocol'

const ratings: Rating[] = ['again', 'hard', 'good', 'easy']
const imageData = /^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const string = (value: unknown): value is string => typeof value === 'string'
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(string)

function schedule(value: unknown): value is Schedule {
  return record(value) && string(value.due) && Number.isFinite(Date.parse(value.due))
    && finite(value.stability) && finite(value.difficulty) && finite(value.reps) && finite(value.lapses)
    && (value.lastReview === undefined || (string(value.lastReview) && Number.isFinite(Date.parse(value.lastReview))))
}

function annotation(value: unknown): value is Annotation {
  return record(value) && string(value.id)
    && ['pen', 'highlighter', 'text', 'arrow', 'rect', 'ellipse', 'mask'].includes(String(value.tool))
    && string(value.color) && finite(value.width) && Array.isArray(value.points) && value.points.every(finite)
}

function image(value: unknown): value is ImageAsset {
  return record(value) && string(value.id) && string(value.name) && string(value.dataUrl) && imageData.test(value.dataUrl)
    && finite(value.rotation) && Array.isArray(value.annotations) && value.annotations.every(annotation)
}

function mistake(value: unknown): value is Mistake {
  if (!record(value)) return false
  if (!string(value.id) || !['inbox', 'ready', 'trashed'].includes(String(value.status))
    || !['exam', 'subject', 'chapter', 'question', 'answer', 'cause', 'note', 'createdAt', 'updatedAt'].every((key) => string(value[key]))
    || !stringList(value.tags) || !Array.isArray(value.images) || !value.images.every(image) || !schedule(value.schedule)) return false
  if (value.questionType !== undefined && !['fill-blank', 'choice', 'short-answer'].includes(String(value.questionType))) return false
  if (value.diagrams !== undefined && (!Array.isArray(value.diagrams) || value.diagrams.length > 12 || !value.diagrams.every((d) => record(d) && string(d.imageId) && string(d.caption) && finite(d.x) && finite(d.y) && finite(d.width) && finite(d.height) && d.x >= 0 && d.y >= 0 && d.width > 0 && d.height > 0 && d.x + d.width <= 1000 && d.y + d.height <= 1000))) return false
  if (value.choice !== undefined && (!record(value.choice) || !['single', 'multiple'].includes(String(value.choice.mode))
    || !Array.isArray(value.choice.options) || !value.choice.options.every((option) => record(option) && string(option.id) && string(option.label) && string(option.text))
    || !stringList(value.choice.correctOptionIds))) return false
  if (value.fillBlank !== undefined && (!record(value.fillBlank) || !Array.isArray(value.fillBlank.blanks)
    || !value.fillBlank.blanks.every((blank) => record(blank) && string(blank.id) && string(blank.answer)))) return false
  if (value.shortAnswer !== undefined && (!record(value.shortAnswer) || !stringList(value.shortAnswer.keyPoints))) return false
  if (value.recognition !== undefined && (!record(value.recognition)
    || !['idle', 'processing', 'done', 'error'].includes(String(value.recognition.status))
    || typeof value.recognition.reviewed !== 'boolean'
    || (value.recognition.confidence !== undefined && !finite(value.recognition.confidence))
    || (value.recognition.message !== undefined && !string(value.recognition.message)))) return false
  return true
}

function taxonomy(value: unknown): value is Taxonomy {
  return record(value) && Array.isArray(value.exams) && value.exams.every((exam) => record(exam) && string(exam.name)
    && Array.isArray(exam.subjects) && exam.subjects.every((subject) => record(subject) && string(subject.name) && stringList(subject.chapters)))
}

function review(value: unknown): value is Review {
  return record(value) && string(value.id) && string(value.mistakeId) && ratings.includes(value.rating as Rating)
    && string(value.answerText) && string(value.reviewedAt) && finite(value.durationSeconds)
    && schedule(value.before) && schedule(value.after)
}

export function parseNotebookBackup(value: unknown): Notebook {
  const settings = record(value) && record(value.reviewSettings) ? value.reviewSettings : undefined
  const intervals = settings && record(settings.intervals) ? settings.intervals : undefined
  if (!record(value) || value.version !== 1 || !Array.isArray(value.items) || !value.items.every(mistake)
    || !Array.isArray(value.reviews) || !value.reviews.every(review) || !taxonomy(value.taxonomy)
    || !settings || !['adaptive', 'custom'].includes(String(settings.mode))
    || !intervals || !ratings.every((rating) => finite(intervals[rating]) && Number(intervals[rating]) >= 1)
    || !string(value.workspaceName) || (value.workspacePath !== undefined && !string(value.workspacePath))) {
    throw new Error('invalid-notebook-backup')
  }
  const notebook = value as unknown as Notebook
  if (notebook.sync && notebook.byoc) throw new Error('ambiguous-sync-provider')
  if (notebook.feishuConnection) parseConnectionInfo(notebook.feishuConnection)
  if (notebook.localByocSpaces !== undefined) {
    if (!record(notebook.localByocSpaces) || Object.keys(notebook.localByocSpaces).length > 100) throw new Error('invalid-direct-spaces')
    for (const space of Object.values(notebook.localByocSpaces)) {
      if (!record(space) || 'localByocSpaces' in space || 'localSyncSpaces' in space) throw new Error('invalid-direct-spaces')
      parseNotebookBackup(space)
    }
  }
  if (notebook.localSyncSpaces !== undefined) {
    if (!record(notebook.localSyncSpaces) || Object.keys(notebook.localSyncSpaces).length > 100) throw new Error('invalid-local-sync-spaces')
    for (const space of Object.values(notebook.localSyncSpaces)) {
      if (!record(space) || 'localSyncSpaces' in space) throw new Error('invalid-local-sync-spaces')
      parseNotebookBackup(space)
    }
  }
  return { ...notebook, items: notebook.items.map(normalizeMistakeType), ...(notebook.sync === undefined ? {} : { sync: validateSyncState(notebook.sync) }), ...(notebook.byoc === undefined ? {} : { byoc: validateDirectState(notebook.byoc) }) }
}
