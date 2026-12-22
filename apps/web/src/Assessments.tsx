import { workspacePath } from './workspaceRoutes'
import { useState } from 'react'
import { assessmentBalance, materials, number, projects, transferSource, units } from './data'
import type { Assessment } from './data'
import { Action, Badge, Card, Empty, Field, Header, Search, Stat, Table } from './ui'

export default function Assessments({
  part,
  items,
  add,
  context,
  count = items.length,
}: {
  part?: string
  items: Assessment[]
  add: (item: Assessment) => void
  context?: { location: string; material: string; horizon: number; date: string }
  count?: number
}) {
  const [query, setQuery] = useState('')
  if (part === 'new')
    return (
      <>
        <Header
          nested
          title="New assessment"
          subtitle="Compare available stock with remaining demand and safety stock."
        >
          <Action to="/assessments" variant="secondary">
            Back to assessments
          </Action>
        </Header>
        <Card title="Assessment inputs">
          <form
            className="module-form"
            onSubmit={(event) => {
              event.preventDefault()
              const fields = new FormData(event.currentTarget)
              const item = {
                id: 'ASM-' + (1040 + count),
                project: String(fields.get('project')),
                material: String(fields.get('material')),
                date: String(fields.get('date')),
                stock: Number(fields.get('stock')),
                demand: Number(fields.get('demand')),
                reserve: Number(fields.get('reserve')),
                horizon: Number(fields.get('horizon')),
              }
              add(item)
              window.location.hash = workspacePath('/assessments/' + item.id)
            }}
          >
            <div className="fields">
              <Field
                label="Location / project"
                name="project"
                options={[...projects, transferSource]}
                value={context?.location}
              />
              <Field label="Material" name="material" options={materials} value={context?.material} />
              <Field label="Available stock" name="stock" type="number" min={0} step="any" />
              <Field label="Remaining demand" name="demand" type="number" min={0} step="any" />
              <Field label="Safety stock" name="reserve" type="number" min={0} step="any" value={5} />
              <Field
                label="Planning horizon (days)"
                name="horizon"
                type="number"
                min={1}
                value={context?.horizon ?? 30}
              />
              <Field
                label="Assessment date"
                name="date"
                type="date"
                value={context?.date ?? new Date().toLocaleDateString('sv-SE')}
              />
            </div>
            <Action submit>
              Run assessment <span aria-hidden="true">→</span>
            </Action>
          </form>
        </Card>
      </>
    )
  if (part) {
    const item = items.find((record) => record.id === part)
    if (!item) return <Empty title="Assessment not found" />
    const { surplus, shortage, status } = assessmentBalance(item)
    const unit = units[materials.indexOf(item.material)]
    return (
      <>
        <Header nested title={item.id} subtitle={item.project + ' · ' + item.material + ' · ' + item.date}>
          <Action to="/assessments" variant="secondary">
            All assessments
          </Action>
        </Header>
        <div className="stats-grid">
          {[
            ['Available stock', item.stock],
            ['Remaining demand', item.demand],
            ['Surplus', surplus],
            ['Shortage', shortage],
          ].map(([label, value]) => (
            <Stat key={label} label={String(label)} value={number(Number(value)) + ' ' + unit} icon="stock" />
          ))}
        </div>
        <Card title="Assessment results" subtitle={item.horizon + '-day planning horizon'}>
          <Table
            columns={['Location', 'Material', 'Safety stock', 'Surplus', 'Shortage', 'Status']}
            rows={[
              [
                item.project,
                item.material,
                item.reserve + ' ' + unit,
                surplus + ' ' + unit,
                shortage + ' ' + unit,
                <Badge>{status}</Badge>,
              ],
            ]}
          />
        </Card>
      </>
    )
  }
  const filtered = items.filter((item) =>
    [item.id, item.project, item.material, assessmentBalance(item).status]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase()),
  )
  return (
    <>
      <Card
        title="Assessments"
        action={
          <div className="actions">
            <Search value={query} onChange={setQuery} />
            <Action to="/assessments/new">+ New assessment</Action>
          </div>
        }
      >
        <Table
          columns={['Assessment', 'Location', 'Material', 'Date', 'Result']}
          rows={filtered.map((item) => [
            <a href={'#' + workspacePath('/assessments/' + item.id)}>{item.id}</a>,
            item.project,
            item.material,
            item.date,
            <Badge>{assessmentBalance(item).status}</Badge>,
          ])}
        />
      </Card>
    </>
  )
}
