# Journey — Definitive MVP specification

Version 1.0 · Initial product scope · Target release v0.1.0

> **Status: historical.** This is the MVP specification that defined the first qualified release
> (v0.1.0). It is kept for product history and decision context. Current behavior is documented in
> [Quick start](../usage/quick-start.md), [Compatibility](../product/compatibility.md) and the
> release notes; where this document and the code disagree, the code and current documentation win.

## 1. Executive decision

Journey should initially be a **local-first, intelligent website demonstration generator that turns a website or locally running web application into a polished, cinematic product demonstration video.**

The initial release should not attempt to become a full video editor, autonomous computer-use platform, browser automation framework, or enterprise SaaS product.

Instead, it should solve one problem exceptionally well:

> Give Journey a website, optionally describe what you want to showcase, and receive a polished video demonstrating its actual functionality—with minimal manual effort.

That is a sufficiently differentiated, useful, and achievable product to release independently.

## Journey v0.1.0

From working application to product demonstration.

**Website**

**Journey**

**Demo video**

Conceptual illustration of the MVP's core experience.

## 2. Official project definition

| Attribute                | MVP decision                                           |
| ------------------------ | ------------------------------------------------------ |
| Project name             | Journey                                                |
| Repository               | `journey`                                              |
| Ownership                | Independent                                            |
| Product category         | Intelligent product demonstration generator            |
| Initial users            | Developers, indie hackers, startup founders, designers |
| Supported applications   | Browser-based websites and web apps                    |
| Execution                | Local machine                                          |
| Primary interface        | CLI                                                    |
| Secondary interface      | Lightweight local web interface                        |
| AI                       | Optional, provider-independent                         |
| Required subscription    | None                                                   |
| Initial export           | MP4                                                    |
| Initial operating system | Windows 11                                             |
| Additional platform      | Linux, subject to qualification                        |
| Repository visibility    | Private initially                                      |
| Distribution license     | Undecided, before public release                       |
| Onlook dependency        | None                                                   |
| Initial release          | v0.1.0                                                 |

The Windows-first approach fits your existing development environment. Local execution also avoids paying for browser infrastructure, cloud rendering, storage, and hosted AI inference before Journey has users.

---

## 3. The actual MVP user experience

A successful first-time experience should look like this:

1. **Provide a website**

   Enter a deployed website URL or a running localhost application.
2. **Describe the demonstration**

   Optionally provide a short instruction, such as “Show how customers customize a piece of jewelry.”
3. **Generate a tour**

   Journey inspects the application and proposes an ordered sequence of meaningful interactions.
4. **Review the sequence**

   Approve, remove, reorder, or edit the proposed steps.
5. **Record**

   Journey performs actual browser interactions with smooth cursor movement, scrolling, clicks, and cinematic framing.
6. **Export**

   Receive a playable MP4 and a reusable Journey project containing the demonstration instructions.

### Example: Jeweler Genie

Your jewelry platform would make an excellent real-world acceptance test.

**Jeweler Genie — Customer experience**

Illustrative generated tour · 40 seconds

---

---

**jeweler-genie-demo.mp4**

1080p · 16:9

These are illustrative scenes, not claims about the site's currently implemented features. Journey must discover and verify actual functionality rather than inventing interactions.

---

# 4. Fixed MVP feature scope

These are the features that belong in v0.1.0. Anything else is deferred unless it is required to make one of these features work correctly.

| ID     | Feature                                   | Priority |
| ------ | ----------------------------------------- | -------- |
| MVP-01 | Website and localhost URL input           | Required |
| MVP-02 | Browser automation                        | Required |
| MVP-03 | Bounded website discovery                 | Required |
| MVP-04 | Automatic demonstration planning          | Required |
| MVP-05 | Optional AI-assisted planning             | Required |
| MVP-06 | Manual step creation and editing          | Required |
| MVP-07 | Smooth cursor movement                    | Required |
| MVP-08 | Smooth scrolling                          | Required |
| MVP-09 | Click highlighting                        | Required |
| MVP-10 | Automatic cinematic zoom                  | Required |
| MVP-11 | Consistent background and browser framing | Required |
| MVP-12 | Adjustable demonstration pacing           | Required |
| MVP-13 | Video capture                             | Required |
| MVP-14 | 1080p MP4 export                          | Required |
| MVP-15 | Saved demonstration projects              | Required |
| MVP-16 | Repeatable demonstration replay           | Required |
| MVP-17 | Command-line interface                    | Required |
| MVP-18 | Lightweight graphical interface           | Required |
| MVP-19 | Action validation and execution safety    | Required |
| MVP-20 | Documentation, testing and distribution   | Required |

This is the maximum initial scope, not the beginning of an expandable feature checklist.

## 5. Functional requirements

### 5.1 Explorer — Application discovery

Journey should inspect a real web application using its DOM, accessible elements, visible content, and navigation structure.

It must identify:

- Navigation links and menus.
- Buttons and calls to action.
- Headings and meaningful content sections.
- Forms and input fields.
- Tabs, dropdowns, and other common controls.
- Same-origin pages and their relationships.
- Potentially sensitive or destructive interactions.

Initial exploration limits:

| Setting                          | Default    |
| -------------------------------- | ---------- |
| Maximum discovered pages         | 10         |
| Maximum navigation depth         | 2          |
| Discovery timeout                | 60 seconds |
| Browser                          | Chromium   |
| Concurrent discovery sessions    | 1          |
| External website navigation      | Disabled   |
| Authentication automation        | Disabled   |
| Form submission during discovery | Disabled   |

Discovery is inspection-first. Journey should not indiscriminately click every visible button to see what happens.

### 5.2 Director — Demonstration planning

The Director turns discovery results into a coherent sequence of presentation steps.

It has three operating modes.

**Automatic mode**

Generates a basic presentation using deterministic rules, prioritizing meaningful content, navigation and low-risk interactions.

No AI model or API key required.

---

**AI-assisted mode**

Uses a user-configured language model to interpret the application's purpose and generate a more coherent demonstration based on discovered elements and the user's objective.

One OpenAI-compatible provider interface initially.

---

**Manual mode**

Allows users to define, edit and reorder interactions themselves.

Complete control without requiring AI.

The Director produces validated structured instructions, not arbitrary executable code.

AI must never directly control the browser. It proposes actions using the same schema as the deterministic planner, and the execution engine validates those actions before performing them.

### 5.3 Actor — Browser execution

The initial action protocol should support exactly these operations:

| Action     | Purpose                               |
| ---------- | ------------------------------------- |
| `navigate` | Navigate to an approved URL           |
| `click`    | Activate a specific element           |
| `hover`    | Reveal or emphasize interface content |
| `scroll`   | Move to a position or element         |
| `type`     | Enter approved demonstration text     |
| `select`   | Choose a dropdown option              |
| `wait`     | Pause or wait for a bounded condition |
| `focus`    | Cinematically frame a target          |
| `assert`   | Confirm an expected application state |

No arbitrary JavaScript execution, terminal access, operating system automation, file uploads, or unrestricted agent-controlled actions are exposed through this protocol.

Elements should be located using accessible roles, names, stable test IDs, labels, and other reliable selectors—not screen coordinates alone.

### 5.4 Motion — Cinematic presentation

Motion is one of Journey's essential differentiators. The exported video must look intentional rather than like a raw automated browser test.

```
<svg viewBox="0 0 160 85" width="100%" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="4" width="152" height="77" rx="6" fill="#19212c" /><rect x="103" y="22" width="39" height="24" rx="4" fill="#34495b" /><path d="M22 65 C48 66 64 28 120 33" stroke="#65d6e8" stroke-width="1.5" stroke-dasharray="4 3" fill="none" /><path d="M118 29 L118 49 L123 43 L128 50 L131 48 L126 40 L135 39 Z" fill="#f3f5f7" /></svg>
```

**Natural cursor movement**

Continuous eased motion instead of teleporting.

```
<svg viewBox="0 0 160 85" width="100%" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="4" width="152" height="77" rx="6" fill="#19212c" /><rect x="49" y="29" width="63" height="26" rx="5" fill="#34495b" /><circle cx="80" cy="42" r="20" stroke="#65d6e8" fill="none" opacity=".3" /><circle cx="80" cy="42" r="12" stroke="#65d6e8" fill="none" opacity=".8" /><circle cx="80" cy="42" r="3" fill="#65d6e8" /></svg>
```

**Click feedback**

Subtle animated emphasis on interaction.

```
<svg viewBox="0 0 160 85" width="100%" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="4" width="152" height="77" rx="6" fill="#19212c" /><rect x="16" y="17" width="128" height="50" rx="4" fill="#2b3847" /><rect x="63" y="21" width="72" height="40" rx="3" stroke="#65d6e8" stroke-width="1.6" fill="#3c5265" /><path d="M52 15 L62 22 M145 12 L135 21 M51 73 L62 61 M145 72 L135 61" stroke="#65d6e8" stroke-width="1.5" /></svg>
```

**Intelligent zoom**

Frame relevant elements without disorienting movement.

**Smooth scrolling**

Controlled pacing between content sections.

Default motion parameters:

| Parameter                     | Default       |
| ----------------------------- | ------------- |
| Cursor movement               | 300–900 ms    |
| Click highlight               | 350 ms        |
| Scroll duration               | 600–1,200 ms  |
| Zoom range                    | 1.0–1.5×      |
| Zoom transition               | 500 ms        |
| Post-interaction hold         | 750 ms        |
| Target demonstration duration | 30–90 seconds |
| Output frame rate             | 30 FPS        |

These are initial tuning values, not rigid requirements where application behavior necessitates different timing.

Only one polished visual style is necessary for the first release, with light and dark background presets.

Do not build an animation marketplace, custom keyframe editor, or elaborate theme system yet.

### 5.5 Capture — Recording and export

Journey must generate a real video of the application being operated, not a reconstruction of its UI.

The capture pipeline must preserve:

- Actual browser rendering.
- Cursor and click timing.
- Page transitions and scrolling.
- Dynamic application state.
- Cinematic camera positions.
- Correct output dimensions and duration.

Initial output specification:

| Setting                    | Value       |
| -------------------------- | ----------- |
| Container                  | MP4         |
| Video codec                | H.264       |
| Resolution                 | 1920 × 1080 |
| Aspect ratio               | 16:9        |
| Output frame rate          | 30 FPS      |
| Audio                      | None        |
| Maximum recording duration | 180 seconds |
| Watermark                  | None        |

A 30 FPS output container alone does not establish smooth capture. Actual captured frame cadence, dropped frames, and synchronization must be measured.

### 5.6 Studio Lite — Graphical interface

Journey needs a simple interface, but not a full nonlinear video editor.

## Journey Studio

MVP interface concept

---

Source application

http\://localhost:3000

Demonstration objective

Show the main features of the application.

Automatic mode

16:9 · 1080p

**Demonstration sequence**

4 steps

---

Preview run

Export MP4

Static design concept, not an implemented application.

The interface must provide URL input, planning mode, optional objective, editable action sequence, preview execution, cancellation, progress indicators, video playback, export and project reopening.

A reorderable step list replaces the professional timeline editor for now.

---

# 6. Competitive positioning and dependency decisions

Journey is entering an existing market. Its advantage cannot simply be that it uses AI to generate demonstrations.

| Existing product | Relevant capability                        | Journey's approach       |
| ---------------- | ------------------------------------------ | ------------------------ |
| Scrolltape       | Automated website presentation             | Research reference       |
| Screen Studio    | Cinematic screen recordings                | Visual quality benchmark |
| Screenity        | Recording, zooming and annotations         | Research reference       |
| Openscreen       | Open-source cinematic recording            | Rendering benchmark      |
| Playwright       | Reliable browser automation and recording  | Core dependency          |
| Supademo         | Interactive demos and AI integrations      | Commercial competitor    |
| Arcade           | Product storytelling and video creation    | Commercial competitor    |
| DemoReady        | Autonomous product demonstration recording | Direct competitor        |
| Tella            | Automated website video capture            | Direct competitor        |

DemoReady already advertises autonomous exploration, storytelling, browser interaction and polished video generation. Supademo offers agent-driven demo creation through MCP, while Tella has introduced automated website capture. These are direct indications that Journey's intended market exists, but also that its differentiation must be deliberate.

### Journey's initial competitive advantages

- Local-first execution, including development servers.
- No mandatory account, subscription or cloud infrastructure.
- Reusable, editable demonstration definitions.
- AI-assisted or completely AI-free operation.
- Developer-friendly automation and repeatable exports.
- Actual application interactions rather than simulated mockups.
- Independent implementation with future extensibility.

These are product objectives, not yet verified competitive advantages.

### Build versus reuse

Journey should own its distinctive product logic while leveraging mature existing technology for commodity functionality.

| Component                    | Decision                                       |
| ---------------------------- | ---------------------------------------------- |
| Browser engine               | Reuse Chromium                                 |
| Browser automation           | Reuse Playwright                               |
| Element identification       | Reuse Playwright locators and browser DOM APIs |
| Application discovery        | Custom                                         |
| Demonstration planning       | Custom                                         |
| AI model                     | User-provided                                  |
| AI orchestration             | Lightweight custom implementation              |
| Action protocol              | Custom                                         |
| Replay engine                | Custom, built on Playwright                    |
| Camera and motion algorithms | Custom                                         |
| Browser capture              | Reuse Playwright                               |
| Video encoding               | Reuse FFmpeg                                   |
| User interface primitives    | Reuse existing libraries                       |
| Project format               | Custom                                         |
| Full video editing engine    | Do not build                                   |

Playwright already provides locator-based automation, actionability checks, tracing, video recording and screencasting functionality. Reimplementing those capabilities would be unnecessary and counterproductive.

Screenity and Openscreen are particularly relevant visual references because they already demonstrate automated zooming, cursor emphasis and polished screen recording workflows.

---

# 7. Definitive technical architecture

One shared engine, two interfaces, one versioned action protocol. No microservices required.

## 7.1 Technology stack

| Layer                     | Selected technology                        |
| ------------------------- | ------------------------------------------ |
| Language                  | TypeScript                                 |
| Runtime                   | Supported Node.js LTS                      |
| Package manager           | pnpm                                       |
| Workspace                 | pnpm workspaces                            |
| Browser automation        | Playwright                                 |
| Browser                   | Chromium                                   |
| Runtime schema validation | Zod                                        |
| Local HTTP server         | Fastify                                    |
| Frontend                  | React + Vite                               |
| UI components             | shadcn/ui                                  |
| Styling                   | Tailwind CSS                               |
| CLI                       | Commander.js                               |
| Logging                   | Pino                                       |
| Capture                   | Playwright video or screencast adapter     |
| Motion composition        | TypeScript + lightweight frame composition |
| Video encoding            | FFmpeg                                     |
| Project persistence       | Versioned JSON and local files             |
| Unit testing              | Vitest                                     |
| End-to-end testing        | Playwright                                 |
| Formatting                | Prettier                                   |
| Linting                   | ESLint                                     |
| CI/CD                     | GitHub Actions                             |
| Distribution              | GitHub Releases and source installation    |

The exact dependency versions should be verified and pinned during repository initialization.

### Architectural restrictions

The MVP does **not** need PostgreSQL, Redis, Docker, Kubernetes, cloud workers, Electron, authentication servers, vector databases or separate microservices.

It should be a straightforward local application with modular internal boundaries.

## 7.2 Repository structure

```
journey/
├── apps/
│   ├── cli/
│   └── studio/
├── packages/
│   ├── core/
│   │   └── src/
│   │       ├── explorer/
│   │       ├── director/
│   │       ├── actor/
│   │       ├── motion/
│   │       ├── capture/
│   │       ├── replay/
│   │       └── safety/
│   └── protocol/
├── tests/
│   ├── fixtures/
│   ├── integration/
│   ├── e2e/
│   └── benchmarks/
├── examples/
├── docs/
│   ├── product/
│   ├── architecture/
│   ├── decisions/
│   └── usage/
├── scripts/
├── .github/
│   └── workflows/
├── README.md
├── SECURITY.md
├── CHANGELOG.md
├── THIRD_PARTY_NOTICES.md
├── AGENTS.md
├── package.json
├── pnpm-lock.yaml
└── pnpm-workspace.yaml
```

Keep the engine together initially. Internal modules should only become independently distributed packages when there is a concrete reason.

## 7.3 Project format

Journey needs an independent, human-readable file format from the beginning.

Example `demo.journey.json`:

```
{
  "schemaVersion": 1,
  "name": "Product demonstration",
  "target": {
    "url": "http://localhost:3000"
  },
  "presentation": {
    "width": 1920,
    "height": 1080,
    "fps": 30,
    "theme": "dark",
    "motion": "smooth"
  },
  "steps": [
    {
      "id": "step-001",
      "action": "navigate",
      "url": "http://localhost:3000"
    },
    {
      "id": "step-002",
      "action": "scroll",
      "target": {
        "strategy": "heading",
        "name": "Features"
      }
    },
    {
      "id": "step-003",
      "action": "click",
      "target": {
        "strategy": "role",
        "role": "button",
        "name": "Get started"
      },
      "motion": {
        "zoom": 1.3,
        "durationMs": 600
      }
    },
    {
      "id": "step-004",
      "action": "wait",
      "durationMs": 1500
    }
  ]
}
```

The example is illustrative; the final schema must define strict validation, allowed action parameters, bounds and error behavior.

This format becomes the foundation for future MCP integrations, SDKs, agents, CI pipelines and advanced editing without requiring any of those integrations in the initial release.

## 7.4 Command-line interface

The following commands constitute the initial CLI contract:

| Command                   | Function                                                    |
| ------------------------- | ----------------------------------------------------------- |
| `journey init`            | Initialize a demonstration project                          |
| `journey discover <url>`  | Inspect an application                                      |
| `journey plan <url>`      | Generate a demonstration sequence                           |
| `journey validate <file>` | Validate a project                                          |
| `journey preview <file>`  | Execute a visible preview                                   |
| `journey record <file>`   | Execute and capture the demonstration                       |
| `journey export <run>`    | Render an existing recording into MP4                       |
| `journey generate <url>`  | Generate a plan and, after approval, export a demonstration |
| `journey studio`          | Launch Studio Lite                                          |
| `journey doctor`          | Diagnose installation and dependency problems               |

The flagship command should eventually be as simple as:

```
journey generate http://localhost:3000
```

Or with optional AI assistance:

```
journey generate http://localhost:3000 \
  --goal "Demonstrate the onboarding experience" \
  --planner ai
```

These are proposed command interfaces, not currently available commands.

---

# 8. Recording and rendering strategy

This is the most technically important part of the MVP and should be proven before investing heavily in Studio or AI.

**Actual browser execution**

Chromium + Playwright

**Video capture**

Browser frames and timestamps

**Motion metadata**

Cursor, clicks, targets and timing

**Journey compositor**

Camera framing, easing, background and effects

**FFmpeg encoding**

Final 1080p MP4

The raw recording and motion information should be stored separately. This allows the user to adjust presentation styling and re-export without repeating every browser interaction.

### Mandatory technical feasibility test

Before committing to the production recording adapter, compare:

| Method                     | Evaluation                                 |
| -------------------------- | ------------------------------------------ |
| Playwright native video    | Quality, timing, reliability               |
| Playwright screencast API  | Frame cadence and control                  |
| Direct Chromium screencast | Fallback if existing APIs are insufficient |

Modern Playwright documentation includes real-time screencast functionality as well as native video recording. These should be evaluated before developing custom capture infrastructure.

Select one production capture method based on benchmark results. Do not maintain three capture implementations for v0.1.0.

Remotion should also be evaluated as a rendering alternative, but I would not make it an initial dependency. Its licensing has commercial-use conditions that require consideration, and Journey's initial motion requirements are much narrower than a full video composition framework.

FFmpeg licensing also depends on the selected build and codecs. For the private beta, use an explicitly installed external FFmpeg executable. Audit redistribution and codec licensing before bundling binaries commercially.

---

# 9. Reliability, security and privacy

Journey operates real applications. An accidental click can have real consequences.

The MVP must include these safeguards from the beginning.

| Risk                     | Required mitigation                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Accidental purchases     | Block checkout and purchase confirmation actions by default                             |
| Data deletion            | Block destructive actions                                                               |
| Form submission          | Require explicit approval; disabled during exploration                                  |
| Sensitive information    | Exclude passwords, tokens and sensitive fields from AI inputs and logs                  |
| Unexpected navigation    | Restrict top-level navigation to approved origins                                       |
| Local network access     | Require explicit target authorization; block unapproved private addresses and redirects |
| Prompt injection         | Treat all webpage content as untrusted data                                             |
| Malicious AI output      | Validate against the restricted action schema                                           |
| Browser credentials      | Use a separate, temporary browser context                                               |
| Unrestricted execution   | No model-generated JavaScript or shell commands                                         |
| Excessive usage          | Bound page counts, action counts, timeouts and AI requests                              |
| Failure during recording | Stop safely and preserve diagnostic artifacts                                           |
| Local API exposure       | Bind to loopback and enforce origin and session-token checks                            |

A fresh browser session should be the default. Journey must never automatically import a user's normal browser profile, cookies, passwords or credentials.

The automatic planner should primarily perform read-only presentation actions. Interactive form changes may be included in an approved test environment using synthetic values.

For v0.1.0, authenticated application automation is outside the supported scope.

No telemetry or external uploading is enabled by default. AI mode must clearly disclose what application information is sent to the configured model provider.

---

# 10. Explicitly excluded from the MVP

This is as important as deciding what to build.

**Application coverage**

Native desktop applications

Native mobile applications

Complex authenticated workflows

Multi-tab demonstrations

Cross-browser support

**Advanced presentation**

AI voiceovers

Music and sound effects

Advanced video editing

Interactive HTML exports

GIF and WebM export

**Integrations**

MCP server

Public SDK

Plugin marketplace

IDE extensions

Onlook integration

**Infrastructure**

Cloud rendering

User accounts

Team workspaces

Subscription billing

Hosted demonstration libraries

Other deferred capabilities include autonomous source-code understanding, automatic development server launching, visual computer-use models, browser extensions, advanced live presentation controls, collaborative editing and marketplace distribution.

Journey can eventually support these things. None are necessary to prove its initial value.

---

# 11. Implementation roadmap

Development should proceed through evidence-based completion gates rather than expanding into parallel, unfinished features.

1. **J001 — Project foundation**

   Establish the private repository, scope document, architecture, development environment, CI and initial license policy. Pin dependencies.

   Exit gate: Clean installation, build, lint and test workflow.
2. **J002 — End-to-end technical feasibility**

   Create one demonstration of a controlled fixture application. Execute actual interactions, capture browser footage, add visible cinematic motion and export MP4.

   Exit gate: A real, watchable product demonstration exists.
3. **J003 — Protocol and execution engine**

   Implement the versioned project format, action validation, element resolution, execution, assertions, logs, cancellation and error handling.

   Exit gate: Saved projects replay without AI.
4. **J004 — Explorer and deterministic Director**

   Implement bounded discovery, semantic element extraction, page relationships and rule-based demonstration planning.

   Exit gate: A URL can become an executable demonstration without manual scripting.
5. **J005 — Production motion and export**

   Refine cursor movements, clicks, scrolling, zooming, timing, background composition and 1080p encoding.

   Exit gate: Automated demonstrations are visually suitable for a product showcase.
6. **J006 — AI-assisted planning**

   Add the single provider interface, structured planning output, bounded requests, prompt-injection safeguards and deterministic fallback.

   Exit gate: AI improves relevant demonstration plans without bypassing validation.
7. **J007 — CLI and Studio Lite**

   Complete the command interface and lightweight graphical workflow, including project editing, preview, recording, reopening and export.

   Exit gate: A new user can operate Journey without modifying source code.
8. **J008 — Qualification and security**

   Execute fixture tests, real-world application tests, capture benchmarks, dependency audits, failure recovery tests and platform qualification.

   Exit gate: All MVP release-blocking acceptance criteria are satisfied.
9. **J009 — Release v0.1.0**

   Package the working product, documentation, examples, demonstration videos, changelog, known limitations and installation instructions.

   Exit gate: A new user can independently install and successfully use the release.

The most important distinction from the original roadmap is that **J002 must produce a complete, tangible demonstration video before the project receives additional architectural complexity.**

# 12. Testing and qualification

## 12.1 Standard test applications

Journey should include controlled fixtures with known expected behavior.

| Fixture                       | Tests                               |
| ----------------------------- | ----------------------------------- |
| Marketing landing page        | Scrolling, headings, navigation     |
| Multi-page website            | URL discovery and transitions       |
| React single-page application | Client-side navigation              |
| Dashboard                     | Tabs, filters and dynamic content   |
| Product configurator          | Selectors and dynamic previews      |
| Demo form                     | Typing and selection                |
| Delayed-loading application   | Readiness and bounded waits         |
| Broken application            | Missing elements and error handling |
| Hostile application           | Prompt injection and unsafe links   |
| Sensitive application         | Data protection and blocked actions |

## 12.2 Real-world validation

In addition to controlled fixtures, I recommend qualifying Journey against your own applications.

| Project                    | Demonstration objective                        |
| -------------------------- | ---------------------------------------------- |
| Jeweler Genie              | Customer-facing product exploration            |
| ModelGenome                | Complex data-oriented interface                |
| Integrated Market Platform | Dashboard and safe paper-trading visualization |
| Search Everywhere Score    | Navigation and analysis results                |
| Journey itself             | Demonstrate its own workflow                   |

Only available browser interfaces should be used, with seeded or synthetic data where appropriate. No trading, purchasing or other consequential operations should occur.

This gives you practical test subjects and produces genuinely useful marketing content for your existing projects.

## 12.3 Release acceptance criteria

These are proposed engineering qualification targets, not existing benchmark results.

## Release qualification checklist

/

---

Manually track verified release gates.

[Copy checklist]

Replay reliability refers to reproducing the intended sequence and resulting application state under controlled conditions. Journey cannot guarantee pixel-identical recordings of live websites whose data, network behavior or interfaces change.

---

# 13. Development economics

Journey should remain inexpensive to develop and operate.

| Expense                       | Initial target          |
| ----------------------------- | ----------------------- |
| Private GitHub repository     | $0                      |
| Development dependencies      | $0                      |
| Browser automation            | $0                      |
| Local rendering               | $0 in service fees      |
| Local project storage         | $0 in service fees      |
| Deterministic planning        | $0                      |
| Local Studio                  | $0                      |
| Required cloud infrastructure | $0                      |
| Optional AI requests          | User/provider dependent |
| Domain and website            | Deferred                |

Target mandatory recurring infrastructure cost

# $0/month

Excludes hardware, electricity, optional AI usage and any future commercial licensing expenses.

There is no reason to introduce paid hosting or an operational cloud bill before Journey proves that people want to use it.

---

# 14. Repository, licensing and release strategy

## Private development

The initial repository should remain private while the architecture, product quality and competitive position are being established.

Recommended repository description:

An intelligent, local-first presentation engine that transforms real websites and web applications into cinematic, repeatable product demonstrations.\

Recommended GitHub topics:

`browser-automation` `product-demo` `screen-recording` `playwright` `developer-tools` `ai-agents` `typescript` `video-generation` `local-first`

### Initial licensing policy

Do not prematurely select an MIT, Apache, GPL or other public distribution license.

Keep Journey's original code private, maintain third-party notices and evaluate dependency licensing as part of implementation.

Potential future distribution models include proprietary software, permissive open source, open core and dual licensing.

The decision should be made before distributing Journey outside authorized private testing—not after publishing the repository.

## Release sequence

| Release            | Purpose                             |
| ------------------ | ----------------------------------- |
| Internal prototype | Prove complete recording and export |
| Internal alpha     | Core engine and automatic planning  |
| Private beta       | Complete MVP, external testing      |
| v0.1.0             | First qualified distribution        |
| v0.2.0 onward      | Evidence-driven improvements        |

The first qualified distribution should include an installation method, release notes, quick-start documentation, three example projects, troubleshooting instructions, a polished Journey-generated product demo, known limitations and verified platform support.

Public source availability remains a separate founder decision.

---

# 15. Post-release roadmap

This roadmap is deliberately nonbinding. Features should be prioritized based on actual usage, feedback and technical evidence after v0.1.0.

| Version | Potential focus                                            |
| ------- | ---------------------------------------------------------- |
| v0.2    | Better discovery and planning, safe authenticated sessions |
| v0.3    | Advanced editing, timelines and keyframes                  |
| v0.4    | MCP, SDK and CI integrations                               |
| v0.5    | Narration, captions and additional export formats          |
| v0.6    | Advanced live presentation capabilities                    |
| v0.7    | Repository awareness and automatic release demos           |
| v0.8    | Interactive walkthrough publishing                         |
| v0.9    | Broader platform support and extensibility                 |
| v1.0    | Stable, mature presentation platform                       |

These releases are not commitments. Successful features might warrant earlier development; unwanted features might never be built.

# 16. Product success metrics

After release, the primary success measure should be:

**The percentage of users who successfully generate a shareable product demonstration.**

Other useful initial targets:

Time to first demo

# Under 5 min

Excluding first-time installation

Manual editing time

# Under 2 min

For supported, simple applications

Controlled replay success

# ≥ 95%

Initial external testers

# 10–20

All are initial product targets to validate, not measured performance.

Do not prioritize GitHub stars, repository size, number of supported models, lines of code, number of integrations or artificial test-count growth over actual successful demonstrations.

---

# 17. Initial development authorization and scope control

The following should be treated as Journey's initial project charter.

| Area                     | Decision                                 |
| ------------------------ | ---------------------------------------- |
| Core product             | Defined                                  |
| MVP requirements         | Defined                                  |
| Architectural boundaries | Defined                                  |
| Technology stack         | Selected, subject to feasibility testing |
| Development order        | Defined                                  |
| Release criteria         | Defined                                  |
| Private repository       | Recommended                              |
| Public license           | Pending founder decision                 |
| Paid infrastructure      | Not authorized                           |
| Public publishing        | Not authorized                           |
| Commercial commitments   | Not authorized                           |
| Scope expansion          | Requires justification and approval      |
| Repository creation      | Not yet performed                        |

The main unresolved technical risk is reliable, visually smooth browser capture and synchronized motion composition. That is why the recording feasibility test precedes the full application build.

The main unresolved product risk is whether automated local-first demonstration generation is sufficiently differentiated from existing products.

Neither risk requires delaying the initial implementation indefinitely, but both must be tested before making ambitious product claims.

# 18. Final MVP definition

# Journey v0.1.0

Independent intelligent product demonstration engine

---

**Input**

A website URL or local web application, with an optional demonstration objective.

**Intelligence**

Bounded discovery, automatic planning and optional AI assistance.

**Execution**

Real browser interactions with smooth cinematic motion and validated actions.

**Output**

A polished 1080p MP4 and a reusable demonstration project.

**Experience**

A straightforward CLI and lightweight graphical interface, operating locally without mandatory paid services.

**This is where I would freeze the MVP.** It is substantial enough to be a legitimate standalone product, but constrained enough to avoid spending months building integrations and infrastructure for a product that has not yet been released.

Journey's first achievement should not be having the most sophisticated architecture or the largest feature set. It should be producing a genuinely impressive demonstration video from a URL with remarkably little effort.