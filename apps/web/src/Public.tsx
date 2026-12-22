import { useState } from 'react'
import { Action, Brand, Icon, Modal } from './ui'
import { homeConstruction } from './assets/photography'
import blueprint from './assets/login-blueprint.svg'
import rawabi640 from './assets/photography/rawabi-construction-640.webp'
import rawabi1280 from './assets/photography/rawabi-construction-1280.webp'

const features = [
  ['stock', 'Surplus & Shortage', 'See where materials are available and where projects need more.'],
  ['optimization', 'Optimization', 'Compare transfer and purchase costs before committing to a plan.'],
  ['simulator', 'What-If Simulation', 'Test changes in deadlines, quantities and supplier pricing.'],
  ['procurement', 'BOQ & Procurement', 'Connect bills of quantities to demand, orders and documents.'],
  ['supplier', 'Supplier Intelligence', 'Compare quotes and review evidence from previous deliveries.'],
  ['analytics', 'Analytics', 'Track material movement, purchasing and recovery.'],
  ['predictive', 'Predictive Analytics', 'Spot unusual activity and prepare for potential shortages.'],
]

export function Home({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="public">
      <header className="public-header">
        <Brand />
        <nav aria-label="Public navigation">
          <a href="#/features">Capabilities</a>
          <a href="#/how-it-works">How it works</a>
        </nav>
        <Action to={signedIn ? '/dashboard' : '/login'} variant="secondary">
          {signedIn ? 'Open workspace' : 'Log in'} <Icon name="arrow" size={16} />
        </Action>
      </header>
      <main>
        <section className="home-hero">
          <div>
            <span className="eyebrow">
              <Icon name="leaf" size={17} /> SUSTAINABLE CONSTRUCTION
            </span>
            <h1>
              Build more.
              <br />
              <em>Waste less.</em>
            </h1>
            <p>
              Plan materials across construction projects in Palestine. Match stock to site demand, compare
              local supplier quotes, and reuse surplus where it is needed.
            </p>
            <div className="actions">
              <Action variant="amber" to={signedIn ? '/dashboard' : '/login'}>
                Open workspace <Icon name="arrow" size={17} />
              </Action>
              <Action variant="secondary" to="/features">
                Explore capabilities
              </Action>
            </div>
          </div>
          <figure className="hero-figure">
            <img
              {...homeConstruction}
              className="home-hero-photo"
              sizes="(max-width: 730px) 90vw, (max-width: 1440px) 43vw, 577px"
              alt="Tower cranes above concrete buildings under construction in Beirut"
              fetchPriority="high"
            />
            <figcaption className="photo-credit">
              Beirut, Lebanon ·{' '}
              <a href="https://commons.wikimedia.org/wiki/File:Beirut_under_construction_(4694166183).jpg">
                Francisco Anzola
              </a>{' '}
              · <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a> · Cropped
            </figcaption>
          </figure>
        </section>
        <section className="public-section" id="features">
          <span className="eyebrow">CAPABILITIES</span>
          <h2>One workspace for your material decisions</h2>
          <div className="feature-grid">
            {features.map(([icon, title, description]) => (
              <article className="card feature" key={title}>
                <span className="tile green">
                  <Icon name={icon} />
                </span>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>
        <section className="public-section how" id="how-it-works">
          <span className="eyebrow">HOW IT WORKS</span>
          <h2>From project demand to a sourcing plan</h2>
          <div className="grid three">
            {[
              ['Assess stock', 'Record available material, remaining demand and safety stock.'],
              [
                'Compare options',
                'Evaluate site transfers and supplier purchases against cost and deadline.',
              ],
              ['Track the outcome', 'Follow purchase orders, delivery evidence and material recovery.'],
            ].map(([title, description], index) => (
              <article key={title}>
                <span className="tile green">{index + 1}</span>
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
          <figure className="construction-context">
            <img
              src={rawabi640}
              srcSet={rawabi640 + ' 640w, ' + rawabi1280 + ' 1280w'}
              sizes="(max-width: 730px) 90vw, 700px"
              width={1280}
              height={720}
              loading="lazy"
              decoding="async"
              alt="Cranes and unfinished apartment buildings on the hillside at Rawabi"
            />
            <figcaption>
              <strong>Construction at Rawabi, 2014</strong>
              <p>
                Construction sites need a clear view of what is in stock, what is already ordered, and where
                surplus can be used.
              </p>
              <small>
                Photo by{' '}
                <a href="https://commons.wikimedia.org/wiki/File:Rawabi_-_industrial_area.jpg">Sir Shurf</a>
                {' / '}
                <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>
                {' / '}Resized and encoded as WebP
              </small>
            </figcaption>
          </figure>
        </section>
        <section className="public-section value">
          <h2>Put available stock to work</h2>
          <p>
            Give project teams a shared view of materials so they can move surplus where it’s needed and plan
            purchases around genuine shortages.
          </p>
          <Action variant="amber" to={signedIn ? '/dashboard' : '/login'}>
            Open workspace <Icon name="arrow" size={17} />
          </Action>
        </section>
      </main>
      <footer className="public-footer">
        <Brand />
        <span>Construction resource management</span>
        <a href="#/login">Workspace sign-in</a>
      </footer>
    </div>
  )
}

export function Login({ onLogin }: { onLogin: () => void }) {
  const [visible, setVisible] = useState(false)
  return (
    <main className="login">
      <section className="login-visual">
        <img
          src={blueprint}
          className="login-blueprint"
          width={680}
          height={500}
          alt="Architectural drawing of a concrete building frame and its floor levels"
        />
        <Brand />
        <div>
          <span className="eyebrow">REBUILD WORKSPACE</span>
          <h1>
            Resources
            <br />
            in motion.
          </h1>
          <p>Make smarter material decisions across every construction project.</p>
        </div>
      </section>
      <section className="login-panel">
        <div className="login-form">
          <Brand />
          <h2>Welcome back</h2>
          <p>Open the ReBuild demo to manage projects, materials, and resources.</p>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              onLogin()
            }}
          >
            <label className="field">
              Email address
              <input type="email" name="email" placeholder="jana@company.com" autoComplete="email" required />
            </label>
            <div className="password">
              <label className="field">
                Password
                <input
                  type={visible ? 'text' : 'password'}
                  name="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  required
                />
              </label>
              <button
                type="button"
                aria-label={visible ? 'Hide password' : 'Show password'}
                onClick={() => setVisible(!visible)}
              >
                <Icon name="eye" />
              </button>
            </div>
            <div className="forgot">
              <Modal title="Reset your password" label="Forgot password?">
                <p>Password reset is unavailable in the demo workspace.</p>
              </Modal>
            </div>
            <Action variant="amber" submit>
              Log in <Icon name="arrow" size={17} />
            </Action>
            <small>Demo workspace. Use a sample email and password.</small>
          </form>
          <a className="text-link" href="#/">
            Back to home
          </a>
        </div>
      </section>
    </main>
  )
}
