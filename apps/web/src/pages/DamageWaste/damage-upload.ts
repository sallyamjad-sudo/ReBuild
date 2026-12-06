import { ApiError } from '../Projects/api'
import type { Access } from '../Projects/project-hooks'
import type { CaseDetail } from './damage-model'

const apiBase = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
export const evidencePath = (report: string) => apiBase + '/damage-waste/reports/' + report + '/evidence'

async function prepareImage(file: File) {
  if (!file.type.startsWith('image/') || file.size > 30 * 1024 * 1024)
    throw new Error('Choose an image smaller than 30 MB.')
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) { bitmap.close(); throw new Error('This browser could not prepare the image.') }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise<File>((resolve, reject) => canvas.toBlob(blob => {
    if (!blob || blob.size > 5 * 1024 * 1024) reject(new Error('The prepared image exceeds 5 MB.'))
    else resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.png', { type: 'image/png' }))
  }, 'image/png'))
}

export async function uploadImage(
  access: Access, report: string, stage: string, operationId: string | undefined,
  file: File, requestKey: string, progress: (percent: number) => void, description?: string,
) {
  const image = await prepareImage(file)
  const payload = new FormData()
  payload.set('stage', stage)
  if (operationId) payload.set('operationId', operationId)
  if (description) payload.set('description', description)
  payload.set('requestKey', requestKey)
  payload.set('file', image)
  return new Promise<CaseDetail>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', evidencePath(report))
    request.setRequestHeader('Authorization', 'Bearer ' + access.session.accessToken)
    request.responseType = 'json'
    request.timeout = 60_000
    request.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.round(100 * event.loaded / event.total))
    }
    request.onload = () => {
      if (request.status === 401) access.expire()
      if (request.status >= 200 && request.status < 300) resolve(request.response as CaseDetail)
      else reject(new ApiError(request.status, String(request.response?.message ?? 'The evidence upload failed.')))
    }
    request.onerror = request.ontimeout = () => reject(new Error('The evidence upload did not finish. Retry the upload.'))
    request.send(payload)
  })
}
