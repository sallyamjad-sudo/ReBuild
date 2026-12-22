import { workspacePath } from './workspaceRoutes'
import { useState } from 'react'
import type { demoOrders } from './data'
import {
  anomalies,
  assessmentBalance,
  forecastMaterial,
  materials,
  money,
  projects,
  supplierNames,
} from './data'
import type { Assessment } from './data'
import { Action, Badge, Card, Header, Icon, Stat, Table } from './ui'
import { TrendChart } from './Charts'
import { dashboardConstruction } from './assets/photography'

export default function Dashboard({ records, orders }: { records: Assessment[]; orders: typeof demoOrders }) {
  const [period, setPeriod] = useState('Last 6 months')
  const shortageCount = records.filter((item) => assessmentBalance(item).shortage > 0).length
  const forecast = forecastMaterial(projects[0], materials[0], 8, 30)
  return (
    <>
      <Header title="Overview" subtitle="Here's what’s happening across your construction projects.">
        <label className="period">
          <Icon name="calendar" size={16} />
          <select
            aria-label="Dashboard date range"
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
          >
            <option>Last 6 months</option>
            <option>Last 3 months</option>
          </select>
        </label>
        <Action to="/assessments/new">
          <Icon name="plus" size={17} /> New assessment
        </Action>
      </Header>
      <section className="welcome" aria-labelledby="welcome-title">
        <div className="welcome-content">
          <span className="welcome-label">
            <Icon name="building" size={16} /> ReBuild Workspace
          </span>
          <h2 id="welcome-title">
            <span>Good morning,</span> Jana.
          </h2>
          <p>Track materials, optimize sourcing, and keep every project moving.</p>
          <Action to="/analytics" variant="amber">
            Explore analytics <Icon name="arrow" size={18} />
          </Action>
        </div>
        <svg className="welcome-drawing" viewBox="0 0 300 230" fill="none" aria-hidden="true">
          <g stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke">
            <path d="M24 221V93l108-54 104 54v128M132 39v182M24 128l108-46 104 46M24 161l108-34 104 34M24 194l108-23 104 23M58 76v145m36-164v164m76-162v162m34-145v145M9 221h277" />
            <path
              d="M8 82v145m0-133h245m0-16v150m-17-100h32m-32 33h32m-32 33h32m-145-155h18m-9-9v18"
              strokeDasharray="4 5"
              opacity=".5"
            />
          </g>
        </svg>
        <figure className="welcome-media">
          <img
            {...dashboardConstruction}
            className="welcome-photo"
            sizes="(max-width: 730px) 96vw, (max-width: 950px) 45vw, (max-width: 1440px) 48vw, 720px"
            alt="Workers on timber formwork beside concrete walls and exposed steel reinforcement in Amman"
            decoding="async"
            fetchPriority="high"
          />
          <figcaption className="welcome-credit">
            <a href="https://commons.wikimedia.org/wiki/File:Building_construction_in_Amman.JPG">
              High Contrast
            </a>
            {' / '}
            <a href="https://creativecommons.org/licenses/by/3.0/de/">CC BY 3.0 DE</a>
          </figcaption>
        </figure>
      </section>
      <div className="stats-grid dashboard-stats">
        <Stat label="Demo projects" value={projects.length} icon="building" />
        <Stat label="Shortage assessments" value={shortageCount} icon="stock" tone="sand" />
        <Stat
          label="Sample order subtotal"
          value={money(orders[0].quantity * orders[0].unitRate)}
          icon="money"
          note={orders[0].id + ' / materials only'}
        />
        <Stat label="Sample purchase orders" value={orders.length} icon="procurement" tone="blue" />
      </div>
      <div className="dashboard-grid">
        <Card
          title="Material movement"
          subtitle="Illustrative demand and stock issues across projects"
          action={
            <a className="text-link" href={'#' + workspacePath('/analytics/materials')}>
              View report <Icon name="chevron" size={15} />
            </a>
          }
        >
          <TrendChart period={period} />
        </Card>
        <Card
          title="Alerts & anomalies"
          subtitle="Items that need your attention"
          action={
            <a className="text-link" href={'#' + workspacePath('/predictive/anomalies')}>
              View all <Icon name="chevron" size={15} />
            </a>
          }
        >
          <div className="list">
            {anomalies.map(([title, severity, project], index) => (
              <a className="list-row" key={title} href={'#' + workspacePath('/predictive/anomalies')}>
                <span className={'tile ' + (index === 0 ? 'rose' : 'sand')}>
                  <Icon name={index === 1 ? 'money' : 'warning'} size={18} />
                </span>
                <span className="list-text">
                  <strong>{title}</strong>
                  <small>{project}</small>
                </span>
                <Badge>{severity}</Badge>
              </a>
            ))}
          </div>
        </Card>
        <Card
          title="Latest assessments"
          action={
            <a className="text-link" href={'#' + workspacePath('/assessments')}>
              View all <Icon name="chevron" size={15} />
            </a>
          }
        >
          <Table
            columns={['Assessment', 'Project', 'Material', 'Status']}
            rows={[...records]
              .sort((a, b) => b.date.localeCompare(a.date))
              .slice(0, 3)
              .map((item) => [
                <a href={'#' + workspacePath('/assessments/' + item.id)}>{item.id}</a>,
                item.project,
                item.material,
                <Badge>
                  {item.stock > item.demand + item.reserve
                    ? 'Surplus'
                    : item.stock < item.demand + item.reserve
                      ? 'Shortage'
                      : 'Balanced'}
                </Badge>,
              ])}
          />
        </Card>
        <Card title="Recent activity">
          <div className="list">
            {[
              ['Optimization completed', 'Transfer plan ranked first'],
              ['PO-203 issued', projects[1]],
              ['Cement demand assessed', projects[0]],
            ].map(([title, description]) => (
              <div className="list-row" key={title}>
                <span className="tile green">
                  <Icon name="clock" size={17} />
                </span>
                <span className="list-text">
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>
      <div className="grid three">
        <Card title="Active projects">
          <div className="list">
            {projects.map((project) => (
              <div className="list-row" key={project}>
                <Icon name="building" />
                <strong>{project}</strong>
                <Badge>Active</Badge>
              </div>
            ))}
          </div>
        </Card>
        <Card title="Optimization summary">
          <div className="panel-body">
            <strong>Compare sourcing options</strong>
            <p>Review transfer and purchase subtotals for a sample request.</p>
            <Action to="/optimization" variant="secondary">
              Run optimization
            </Action>
          </div>
        </Card>
        <Card title="Procurement summary">
          <div className="panel-body">
            <strong>
              {orders.filter((item) => item.status === 'Pending approval').length} demo order pending approval
            </strong>
            <p>Track approval and issue states for sample orders.</p>
            <Action to="/procurement/orders" variant="secondary">
              View orders
            </Action>
          </div>
        </Card>
      </div>
      <div className="grid two">
        <Card title="Supplier coverage">
          <div className="panel-body">
            <strong>{supplierNames.length} sample suppliers</strong>
            <p>Compare quotes and review the sample receipt evidence before choosing a supplier.</p>
            <Action to="/suppliers" variant="secondary">
              Compare suppliers
            </Action>
          </div>
        </Card>
        <Card title="Forecast warning">
          <div className="panel-body">
            <strong>{forecast.shortage} t potential rebar shortage</strong>
            <p>{projects[0]} / 30-day sample forecast</p>
            <Action to="/predictive" variant="secondary">
              Review forecast
            </Action>
          </div>
        </Card>
      </div>
      <Card title="Quick links">
        <div className="quick-links">
          {(
            [
              ['/assessments', 'Material balance', 'stock'],
              ['/procurement', 'Project quantities', 'procurement'],
              ['/analytics', 'Reporting & inventory', 'analytics'],
            ] as const
          ).map(([path, title, icon]) => (
            <a href={'#' + workspacePath(path)} key={path}>
              <Icon name={icon} />
              {title}
              <Icon name="chevron" size={14} />
            </a>
          ))}
        </div>
      </Card>
    </>
  )
}
