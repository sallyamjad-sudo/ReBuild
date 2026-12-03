import { useState } from 'react'
import { query, type Page } from '../Projects/api'
import { Empty, Failure, Pager, Pending, Status } from '../Projects/components'
import { label } from '../Projects/format'
import { useMutation, useQuery, type Access } from '../Projects/project-hooks'
import type { ApprovalContext } from './ApprovalsWorkspace'
import { validateWorkflow, type WorkflowStepInput } from './approval-model'

type Workflow = {
  id: string
  companyId: string
  name: string
  operationType: string
  version: number
  isActive: boolean
}
type Definition = Workflow & {
  approvalSteps: (WorkflowStepInput & {
    id: string
    stepOrder: number
    requiredPermission: { code: string; isActive: boolean }
  })[]
  versions: Pick<Workflow, 'id' | 'name' | 'version' | 'isActive'>[]
  warnings: {
    stepOrder: number
    candidates: number
    minimumApprovals: number
    message: string
  }[]
}
type Step = WorkflowStepInput & { key: string }

export default function Workflows({
  access,
  context,
  revision,
  refresh,
}: {
  access: Access
  context: ApprovalContext
  revision: number
  refresh: () => void
}) {
  const [companyId, setCompanyId] = useState('')
  const [operationType, setOperationType] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(
    new URLSearchParams(location.search).get('workflow') ?? '',
  )
  const [creating, setCreating] = useState(false)
  const [message, setMessage] = useState('')
  const list = useQuery<Page<Workflow>>(
    access,
    '/approvals/workflows' + query({ companyId, operationType, page }),
    revision,
  )
  const detail = useQuery<Definition>(
    access,
    selected
      ? '/approvals/workflows/' + encodeURIComponent(selected)
      : undefined,
    revision,
  )
  const companies = context.companies.filter(
    (company) => company.canReadWorkflows,
  )
  const managed = companies.filter((company) => company.canManage)
  const open = (id: string) => {
    setCreating(false)
    setSelected(id)
    history.replaceState(
      null,
      '',
      '/approvals' + query({ tab: 'workflows', workflow: id }),
    )
  }
  function saved(workflow: Workflow, text: string) {
    setMessage(text)
    open(workflow.id)
    refresh()
  }
  return (
    <>
      <section className="pm-panel">
        <div className="pm-heading">
          <h2>Workflows</h2>
          {managed.length > 0 && (
            <button
              type="button"
              className="pm-primary"
              onClick={() => {
                setMessage('')
                open('')
                setCreating(true)
              }}
            >
              Create workflow
            </button>
          )}
        </div>
        <div className="approval-filters">
          <label>
            Company
            <select
              value={companyId}
              onChange={(event) => {
                setCompanyId(event.target.value)
                setPage(1)
                setMessage('')
                open('')
              }}
            >
              <option value="">All authorized companies</option>
              {companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Operation
            <select
              value={operationType}
              onChange={(event) => {
                setOperationType(event.target.value)
                setPage(1)
                setMessage('')
                open('')
              }}
            >
              <option value="">All operations</option>
              {context.operationTypes.map((type) => (
                <option key={type} value={type}>
                  {label(type)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Failure error={list?.error} />
        {!list && <Pending />}
        {list?.data && (
          <>
            {!list.data.items.length && (
              <Empty>No workflow versions match these filters.</Empty>
            )}
            <ul className="approval-list">
              {list.data.items.map((workflow) => (
                <li key={workflow.id}>
                  <div>
                    <a
                      href={
                        '/approvals' +
                        query({ tab: 'workflows', workflow: workflow.id })
                      }
                      onClick={(event) => {
                        if (
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return
                        event.preventDefault()
                        setMessage('')
                        open(workflow.id)
                      }}
                    >
                      {workflow.name} · Version {workflow.version}
                    </a>
                    <p>
                      {
                        companies.find(
                          (company) => company.id === workflow.companyId,
                        )?.name
                      }{' '}
                      · {label(workflow.operationType)}
                    </p>
                  </div>
                  <Status value={workflow.isActive ? 'ACTIVE' : 'INACTIVE'} />
                </li>
              ))}
            </ul>
            <Pager {...list.data} onPage={setPage} />
          </>
        )}
      </section>
      {message && (
        <p role="status" className="pm-feedback">
          {message}
        </p>
      )}
      {creating && (
        <WorkflowEditor
          access={access}
          context={context}
          initialCompany={
            managed.some((company) => company.id === companyId)
              ? companyId
              : managed[0]?.id
          }
          initialOperation={operationType}
          close={() => setCreating(false)}
          saved={(workflow) => saved(workflow, 'Workflow draft created.')}
        />
      )}
      {selected && !detail && <Pending>Loading workflow version…</Pending>}
      <Failure error={detail?.error} />
      {detail?.data && (
        <WorkflowDetails
          key={detail.data.id}
          access={access}
          context={context}
          workflow={detail.data}
          open={(id) => {
            setMessage('')
            open(id)
          }}
          saved={saved}
        />
      )}
    </>
  )
}

function WorkflowDetails({
  access,
  context,
  workflow,
  open,
  saved,
}: {
  access: Access
  context: ApprovalContext
  workflow: Definition
  open: (id: string) => void
  saved: (data: Workflow, text: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const mutation = useMutation(access)
  const canManage = context.companies.some(
    (company) => company.id === workflow.companyId && company.canManage,
  )
  const latest = workflow.versions[0]?.id === workflow.id
  const required = workflow.approvalSteps.some((step) => step.isRequired)
  const activePermissions = workflow.approvalSteps.every(
    (step) =>
      step.requiredPermission.isActive &&
      context.permissions.some(
        (permission) =>
          permission.id === step.requiredPermissionId &&
          permission.operationType === workflow.operationType,
      ),
  )
  return (
    <section className="pm-panel">
      <div className="pm-heading">
        <h2>
          {workflow.name} · Version {workflow.version}
        </h2>
        <Status value={workflow.isActive ? 'ACTIVE' : 'INACTIVE'} />
      </div>
      <p>{label(workflow.operationType)}</p>
      {canManage && (
        <div className="pm-actions">
          {latest && (
            <button type="button" onClick={() => setEditing(true)}>
              Edit as new version
            </button>
          )}
          <button
            type="button"
            disabled={
              mutation.busy ||
              (!workflow.isActive && (!required || !activePermissions))
            }
            onClick={() =>
              void mutation.submit<Workflow>(
                `/approvals/workflows/${workflow.id}/${workflow.isActive ? 'deactivate' : 'activate'}`,
                'POST',
                undefined,
                (data) =>
                  saved(
                    data,
                    data.isActive
                      ? 'Workflow activated.'
                      : 'Workflow deactivated.',
                  ),
              )
            }
          >
            {workflow.isActive ? 'Deactivate' : 'Activate'}
          </button>
        </div>
      )}
      {!required && (
        <p className="pm-feedback">
          Add at least one required step before activation.
        </p>
      )}
      {!activePermissions && (
        <p className="pm-feedback">
          Replace unavailable approval permissions before activation.
        </p>
      )}
      <Failure error={mutation.error} />
      <h3>Steps</h3>
      <ol className="approval-timeline">
        {workflow.approvalSteps.map((step) => {
          const warning = workflow.warnings.find(
            (item) => item.stepOrder === step.stepOrder,
          )
          return (
            <li key={step.id}>
              <strong>{step.name}</strong>
              <p>
                {step.isRequired ? 'Required' : 'Optional'} ·{' '}
                {step.minimumApprovals} distinct approvals ·{' '}
                {step.requiredPermission.code}
              </p>
              {warning && (
                <small>
                  {warning.candidates} potential company candidates.{' '}
                  {warning.message}
                </small>
              )}
            </li>
          )
        })}
      </ol>
      <h3>Versions</h3>
      <ul className="approval-versions">
        {workflow.versions.map((version) => (
          <li key={version.id}>
            <button
              type="button"
              disabled={version.id === workflow.id}
              onClick={() => open(version.id)}
            >
              Version {version.version} · {version.name}
              {version.isActive ? ' (active)' : ''}
            </button>
          </li>
        ))}
      </ul>
      {editing && (
        <WorkflowEditor
          access={access}
          context={context}
          workflow={workflow}
          close={() => setEditing(false)}
          saved={(data) => saved(data, 'New workflow version created.')}
        />
      )}
    </section>
  )
}

function WorkflowEditor({
  access,
  context,
  workflow,
  initialCompany,
  initialOperation,
  close,
  saved,
}: {
  access: Access
  context: ApprovalContext
  workflow?: Definition
  initialCompany?: string
  initialOperation?: string
  close: () => void
  saved: (data: Workflow) => void
}) {
  const [name, setName] = useState(workflow?.name ?? '')
  const [companyId, setCompanyId] = useState(
    workflow?.companyId ?? initialCompany ?? '',
  )
  const [operationType, setOperationType] = useState(
    workflow?.operationType ?? (initialOperation || 'STOCK_ADJUSTMENT'),
  )
  const [steps, setSteps] = useState<Step[]>(
    () =>
      workflow?.approvalSteps.map((step) => ({
        key: step.id,
        name: step.name,
        requiredPermissionId: step.requiredPermissionId,
        minimumApprovals: step.minimumApprovals,
        isRequired: step.isRequired,
      })) ?? [],
  )
  const [error, setError] = useState('')
  const permissions = context.permissions.filter(
    (permission) => permission.operationType === operationType,
  )
  const mutation = useMutation(access)
  function move(index: number, direction: number) {
    const reordered = [...steps]
    const [step] = reordered.splice(index, 1)
    reordered.splice(index + direction, 0, step)
    setSteps(reordered)
  }
  function update(index: number, patch: Partial<WorkflowStepInput>) {
    setSteps(
      steps.map((step, current) =>
        current === index ? { ...step, ...patch } : step,
      ),
    )
  }
  return (
    <section className="pm-panel" aria-labelledby="workflow-editor">
      <h3 id="workflow-editor">
        {workflow ? 'Create workflow version' : 'Create workflow'}
      </h3>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const validation = validateWorkflow(
            name,
            steps,
            permissions.map(({ id }) => id),
          )
          setError(validation ?? '')
          if (validation) return
          const data = {
            name,
            operationType,
            steps: steps.map(
              ({
                name,
                requiredPermissionId,
                minimumApprovals,
                isRequired,
              }) => ({
                name,
                requiredPermissionId,
                minimumApprovals,
                isRequired,
              }),
            ),
          }
          void mutation.submit<Workflow>(
            workflow
              ? `/approvals/workflows/${workflow.id}/versions`
              : '/approvals/workflows',
            'POST',
            workflow ? data : { ...data, companyId },
            saved,
          )
        }}
      >
        <fieldset className="approval-filters" disabled={mutation.busy}>
          {!workflow && (
            <>
              <label>
                Company
                <select
                  value={companyId}
                  required
                  onChange={(event) => setCompanyId(event.target.value)}
                >
                  {context.companies
                    .filter((company) => company.canManage)
                    .map((company) => (
                      <option key={company.id} value={company.id}>
                        {company.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Operation
                <select
                  value={operationType}
                  onChange={(event) => {
                    setOperationType(event.target.value)
                    setSteps(
                      steps.map((step) => ({
                        ...step,
                        requiredPermissionId: '',
                      })),
                    )
                  }}
                >
                  {context.operationTypes.map((type) => (
                    <option key={type} value={type}>
                      {label(type)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            Workflow name
            <input
              required
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </fieldset>
        {steps.map((step, index) => (
          <fieldset
            className="approval-filters approval-step"
            key={step.key}
            disabled={mutation.busy}
          >
            <legend>Step {index + 1}</legend>
            <label>
              Step name
              <input
                required
                value={step.name}
                maxLength={150}
                onChange={(event) =>
                  update(index, { name: event.target.value })
                }
              />
            </label>
            <label>
              Approval permission
              <select
                required
                value={step.requiredPermissionId}
                onChange={(event) =>
                  update(index, { requiredPermissionId: event.target.value })
                }
              >
                <option value="">Choose an approval permission</option>
                {permissions.map((permission) => (
                  <option value={permission.id} key={permission.id}>
                    {permission.code}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Minimum approvals
              <input
                type="number"
                required
                min={1}
                max={2147483647}
                value={
                  Number.isNaN(step.minimumApprovals)
                    ? ''
                    : step.minimumApprovals
                }
                onChange={(event) =>
                  update(index, {
                    minimumApprovals: event.target.valueAsNumber,
                  })
                }
              />
            </label>
            <label>
              Requirement
              <select
                value={step.isRequired ? 'required' : 'optional'}
                onChange={(event) =>
                  update(index, {
                    isRequired: event.target.value === 'required',
                  })
                }
              >
                <option value="required">Required</option>
                <option value="optional">Optional</option>
              </select>
            </label>
            <div className="pm-actions">
              <button
                type="button"
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                Move up
              </button>
              <button
                type="button"
                disabled={index === steps.length - 1}
                onClick={() => move(index, 1)}
              >
                Move down
              </button>
              <button
                type="button"
                onClick={() =>
                  setSteps(steps.filter(({ key }) => key !== step.key))
                }
              >
                Remove step
              </button>
            </div>
          </fieldset>
        ))}
        <div className="pm-actions">
          <button
            type="button"
            disabled={mutation.busy || steps.length >= 50}
            onClick={() =>
              setSteps([
                ...steps,
                {
                  key: crypto.randomUUID(),
                  name: '',
                  requiredPermissionId: '',
                  minimumApprovals: 1,
                  isRequired: true,
                },
              ])
            }
          >
            Add step
          </button>
          <button className="pm-primary" disabled={mutation.busy}>
            {mutation.busy ? 'Saving…' : 'Save draft'}
          </button>
          <button type="button" disabled={mutation.busy} onClick={close}>
            Cancel editing
          </button>
        </div>
        {error && (
          <p role="alert" className="pm-feedback pm-error">
            {error}
          </p>
        )}
        <Failure error={mutation.error} />
      </form>
    </section>
  )
}
