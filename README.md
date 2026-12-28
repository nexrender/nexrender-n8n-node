![Banner image](https://user-images.githubusercontent.com/10284570/173569848-c624317f-42b1-45a6-ab09-f0ea3c247648.png)

# n8n-nodes-nexrender

This is an n8n community node. It lets you use the Nexrender Cloud API in your n8n workflows to manage templates, render jobs, batches, fonts, secrets, and to read your team.

Nexrender renders Adobe After Effects projects and Lottie animations in the cloud. Its API covers template uploads, job creation, asset changes and more.

Note that this node requires an active subscription with [Nexrender Cloud](https://nexrender.com/). Get your trial [today](https://www.nexrender.com/contact)!

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform.

[Installation](#installation)  
[Operations](#operations)  
[Credentials](#credentials)  
[Compatibility](#compatibility)  
[Usage](#usage)  
[Resources](#resources)  
[Version history](#version-history)

## Installation

Follow the official guide to install community nodes in n8n:

https://docs.n8n.io/integrations/community-nodes/installation/

Package name: `@nexrender/n8n-nodes-nexrender`

## Operations

The node exposes the following resources and operations:

- Template
  - Create: POST /templates — register a template and get upload info
  - List (Deprecated): GET /templates — list templates with embedded project data
  - Get: GET /templates/{id} — get template details
  - Update: PATCH /templates/{id} — update display name
  - Delete: DELETE /templates/{id} — delete a template
  - Get Download URL: GET /templates/{id}/download — presigned URL to download the raw file
  - Get Upload URL: PUT /templates/{id}/upload — fresh presigned upload URL, returned as `uploadInfo`. Replacing a processed file keeps the old one in use until the new one is processed
  - List Metadata: GET /v3/templates — list lightweight template metadata
  - Get Metadata: GET /v3/templates/{id} — get lightweight template metadata
  - List Compositions: GET /v3/templates/{id}/compositions — list discovered compositions with limit/offset
  - List Layers: GET /v3/templates/{id}/layers — list discovered layers with limit/offset

- Job
  - Get Scripting Capabilities — inspect isolated scripting access and operations for After Effects or Lottie with `GET /scripting/capabilities?backend=ae` or `?backend=lottie`
  - Create: POST /jobs — create a render job with template, assets, settings, upload + webhook. `settings.type` can be `video`, `image`, `aep` or `lottie`
  - List: GET /jobs — supports filters: minimal, from, limit, from_date, to_date, states, exclude_states, sort, tags
  - Get: GET /jobs/{id} — job details, progress, stats, output URL. Turn on "Wait Until Finished/Error" to poll until the job is finished, failed, or manually cancelled
  - Get Logs: GET /jobs/{id}/logs — retrieve the stored plain-text render log
  - Cancel: PATCH /jobs/{id}/cancel — cancel a job, including a running isolated script job
  - Cancel Many: POST /jobs/cancel — cancel multiple jobs, including running isolated script jobs
  - Create Join Job: POST /jobs/join — stitch two or more video assets and nested job outputs

- Batch
  - Create: POST /batches — create up to 1000 render jobs in one request. Set a Batch ID to make retries safe; temporary failures (503 `BATCH_RETRYABLE`) are retried with the same batch ID
  - Get: GET /batches/{id} — get batch status, stats, and jobs
  - Cancel: POST /batches/{id}/cancel — cancel cancellable jobs in a batch

- Font
  - Upload: POST /fonts — upload a TTF font (multipart/form-data)
  - List: GET /fonts — list fonts
  - Get: GET /fonts/{id} — get font metadata
  - Delete: DELETE /fonts/{id} — delete a font

- Team
  - Get: GET /team — the team that owns the API token: ID, name, and trial jobs left and end date when on a trial

- Secret
  - List: GET /secrets — list secrets (values not returned)
  - Create: PUT /secrets — create/update secret (name + value)
  - Delete: DELETE /secrets/{id} — delete a secret

## Credentials

Credential: “Nexrender API”

- API Token (required): Bearer token used to authenticate. You can generate a token in the Nexrender app: https://app.nexrender.com/team/settings
- Base URL (optional): Defaults to `https://api.nexrender.com/api/v2`. Override for on-prem environments.

The credential test calls GET /team.

## Compatibility

- Node.js: >= 20 (per package engines)
- n8n: built with Nodes API v1

## Usage

1) Add the Nexrender node to your workflow and select a Resource and Operation.

2) Set up “Nexrender API” credentials with your team API token.

3) Typical flows:

- Upload a new template
  - Operation: Template → Create (returns upload info)
  - Use the returned upload info to upload your file (via HTTP Request or custom logic)

- Render a job
  - Operation: Job → Create
  - Provide the Job body including the template (`template.id`, or `template.src` + `template.name` for an After Effects URL, `template.src` + `settings.engine: "lottie"` for a Lottie URL), `assets`, optional `settings`, `webhook` and `upload` configuration
  - Optionally add a Job → Get node with “Wait Until Finished/Error” after Create to block until completion

- Render many jobs at once
  - Operation: Batch → Create with a `jobs` array, and optionally a `batchItemId` on each job
  - Set Options → Batch ID to a ULID you generate if the workflow may send the same batch again (for example with Retry On Fail). A repeated request creates only the missing jobs and returns status `replayed` or `partial`

- Check your trial
  - Operation: Team → Get returns `trial.jobsLeft` and `trial.expiresAt`, or `trial: null` when the team is not on a trial

- Monitor a job
  - Operation: Job → Get with `jobId`, or use Job → List with filters

- Inspect render logs
  - Operation: Job → Get Logs with `jobId`
  - The node returns `{ "jobId": "...", "logs": "..." }` for use by downstream nodes

- Manage fonts
  - Operation: Font → Upload (multipart/form-data with TTF)
  - Then reference fonts by file name in your job payload if needed

## Script a render

Use **Job → Get Scripting Capabilities** to check `enabled` and `capabilities` for the chosen renderer. A team using legacy After Effects may use isolated Lottie scripting at the same time. For scripted edits, add a script to `assets` in the usual **Job → Create** body. This example changes a static text layer on either renderer.

```json
{
  "type": "script",
  "src": "data:text/javascript,nx.text.set(nx.project.root.layer('Title'), nx.params.get('headline'))",
  "parameters": [{ "key": "headline", "value": "Summer sale" }]
}
```

For hosted JavaScript use a public HTTPS URL in `src`. The optional `digest` field accepts a SHA-256 digest of the exact source bytes as 64 hexadecimal characters. Send variable input as literal JSON values in `parameters`. Scripts see earlier edits in the same asset list. Isolated JavaScript can use promises and top-level `await`. Renderer mutations remain ordered.

If **Continue On Fail** is enabled, a rejected scripting submission returns `error` and the API's `errorCode`. Use a Switch node to distinguish `SCRIPTING_DISABLED` from `SCRIPT_INTEGRITY`. For an accepted job, inspect `scripting.attempts` on the job itself.

Look for `property.list` in the capabilities response to [discover numeric properties](https://www.nexrender.com/docs/cloud/scripting/portable#discover-numeric-properties). Inside the script, `nx.property.list(layer)` returns selectors, dimensions and animation state. Check `property.info` to inspect one selector or `keys.text.replace` for [caption changes](https://www.nexrender.com/docs/cloud/scripting/portable#change-a-caption-at-a-frame). Check the exact layer, selector and operation before editing.

For [numeric animation](https://www.nexrender.com/docs/cloud/scripting/portable#animate-a-numeric-property), check `property.keys.list` and `property.keys.replace`. Read existing keys before replacing a whole track. Both `nx.property.valueAt` and `nx.property.keys.valueAt` use the `property.valueAt` capability for fractional samples.

To [add media layers](https://www.nexrender.com/docs/cloud/scripting/portable#add-media-layers), look for `layer.addImage` on After Effects or Lottie. Both renderers can expose `layer.addVideo` and `layer.addAudio`. For Lottie, use the root composition and choose video output to include sound. One video and up to four sound tracks share the timeline, including any enabled video soundtrack. Pass the media URL as a string parameter to your script. Use `nx.assets.image(url)`, `nx.assets.video(url)` or `nx.assets.audio(url)` inside the script after checking support on the composition.

Check `layer.addShape` and `layer.setParent` to [draw and parent a closed shape](https://www.nexrender.com/docs/cloud/scripting/portable#create-and-parent-a-shape). The `detach` example parameter takes a boolean. For [text layout](https://www.nexrender.com/docs/cloud/scripting/portable#inspect-a-text-layer), look for `text.info` and check the actual text layer in the script. Box dimensions alone cannot confirm whether a caption fits.

The [solid color and blending example](https://www.nexrender.com/docs/cloud/scripting/portable#change-a-solid-color-and-blend-mode) uses `solid.color.set` and `layer.blendingMode.set`. Pass `{"key":"mode","value":"screen"}` in the script's `parameters` array for a lighter result. Validate the string against the layer's advertised `limits.modes` inside the script. Shared After Effects solids are read-only.

Use an uploaded template ID or set `settings.engine` to `"lottie"` for a linked Lottie animation. Choose video or image output for isolated scripts. For After Effects, `ae2026` is the default and `ae2027` requires a matching Worker. After **Job → Get** finishes polling, review `scripting.attempts` for short logs, warnings and errors. Consume `outputUrl` only for a finished render. See the [scripting guide](https://www.nexrender.com/docs/cloud/scripting/overview) for team access and examples.

### Lottie expressions without script assets

[Embedded expressions](https://www.nexrender.com/docs/cloud/scripting/expressions#embedded-lottie-expressions) in linked and stored Lottie templates need both Lottie and scripting access. Check **Job → Get Scripting Capabilities** for Lottie. Use this **Job → Create** body for a linked animation, replacing the example URL.

```json
{
  "template": { "src": "https://assets.example.com/badge.json" },
  "settings": { "engine": "lottie", "type": "video", "quality": "draft" }
}
```

Use `template.id` and omit `settings.engine` for a stored animation. Both render routes and the first thumbnail use isolated checks and sampled values. In an archive, only the selected animation and its reachable precompositions can contain formulas. During upload, the first animation supplies the thumbnail. Use `template.composition` to select the animation to render. Bake unsupported formulas and those in other animations. With scripting disabled, ordinary animations without formulas or script assets still render.

For example, a [stroke formula](https://www.nexrender.com/docs/cloud/scripting/expressions#animate-a-stroke-in-the-lottie-file) goes inside the animation file. Keep the **Job → Create** body unchanged. A separate script can [inspect render settings](https://www.nexrender.com/docs/cloud/scripting/portable#inspect-render-settings) through `nx.comp.info` and `nx.layer.info`. These operations can return optional fields such as time stretch and track matte use.

On **Job → Get**, inspect `stats.error` and any `scripting.attempts`. A successful isolated inspection without script assets reports zero operations even when it samples formulas. A failure with `LOTTIE_EMBEDDED_EXPRESSION` can have no attempt. Check team access and template contents. On a first upload, use **Template → Get Metadata** to inspect the template’s `error` field as well. If **Continue On Fail** returns HTTP 503 with `SCRIPTING_UNAVAILABLE`, no qualified worker pool is available, even for an animation without formulas.

Add a script asset only for additional scripted edits. Leave imported properties unchanged. A script digest covers only that script. Check [expression fidelity](https://www.nexrender.com/docs/cloud/scripting/expressions#check-expression-fidelity) inside the script for sampled motion.

## Resources

- n8n community nodes docs: https://docs.n8n.io/integrations/#community-nodes
- Nexrender Cloud product site: https://nexrender.com/
- Generate an API token: https://app.nexrender.com/team/settings

## Version history

- 0.3.0 — Added Team → Get, safe batch retries with Batch ID, and stopping the job wait on manual cancellation
- 0.2.0 — Added batch, job cancellation, join job, and template metadata/composition/layer operations; fixed template download URL
- 0.1.0 — Initial release: Templates, Jobs, Fonts, Secrets operations
