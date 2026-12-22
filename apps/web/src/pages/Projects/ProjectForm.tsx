import { useState, type FormEvent } from 'react'
import type { Company, Project } from './api'
import { Dialog, Failure } from './components'
import { useMutation, type Access } from './project-hooks'

export default function ProjectForm({
  access,
  project,
  companies = [],
  close,
  onSaved,
}: {
  access: Access
  project?: Project
  companies?: Company[]
  close: () => void
  onSaved: (id: string) => void
}) {
  const mutation = useMutation(access)
  const [validation, setValidation] = useState('')
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const startDate = String(form.get('startDate') || '')
    const endDate = String(form.get('endDate') || '')
    if (startDate && endDate && endDate < startDate) {
      setValidation('End date must be on or after the start date.')
      return
    }
    setValidation('')
    void mutation.submit<{ id: string }>(
      project ? `/projects/${project.id}` : '/projects',
      project ? 'PATCH' : 'POST',
      {
        ...(project ? {} : { companyId: form.get('companyId') }),
        code: form.get('code'),
        name: form.get('name'),
        description: form.get('description'),
        startDate: startDate || null,
        endDate: endDate || null,
      },
      (data) => onSaved(data.id),
    )
  }
  return (
    <Dialog
      title={project ? 'Edit project' : 'New project'}
      close={close}
      busy={mutation.busy}
    >
      <form onSubmit={save} className="pm-form">
        <fieldset disabled={mutation.busy} className="pm-fields">
          {project ? (
            <label>
              Company
              <input value={project.company.name} readOnly />
            </label>
          ) : (
            <label>
              Company
              <select name="companyId" required defaultValue="">
                <option value="" disabled>
                  Select a company
                </option>
                {companies.map((company) => (
                  <option key={company.id} value={company.id}>
                    {company.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Project name
            <input
              name="name"
              required
              maxLength={200}
              defaultValue={project?.name}
            />
          </label>
          <label>
            Project code
            <input
              name="code"
              required
              maxLength={50}
              defaultValue={project?.code}
            />
          </label>
          <label>
            Description
            <textarea
              name="description"
              rows={4}
              maxLength={5000}
              defaultValue={project?.description ?? ''}
            />
          </label>
          <div className="pm-two">
            <label>
              Start date
              <input
                type="date"
                name="startDate"
                defaultValue={project?.startDate?.slice(0, 10)}
              />
            </label>
            <label>
              End date
              <input
                type="date"
                name="endDate"
                defaultValue={project?.endDate?.slice(0, 10)}
              />
            </label>
          </div>
        </fieldset>
        {validation && (
          <p className="pm-feedback pm-error" role="alert">
            {validation}
          </p>
        )}
        <Failure error={mutation.error} />
        <div className="pm-actions">
          <button type="button" onClick={close} disabled={mutation.busy}>
            Cancel
          </button>
          <button className="pm-primary" disabled={mutation.busy}>
            {mutation.busy ? 'Saving…' : 'Save project'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
