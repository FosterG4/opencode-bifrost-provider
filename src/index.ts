import { Plugin, Integration, Model, Provider } from "@opencode/plugin"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { BifrostRpc } from "./rpc.ts"

const PROVIDER_ID = "bifrost"
const INTEGRATION_ID = "bifrost"
const DEFAULT_BASE_URL = "http://127.0.0.1:8080/v1"
const KEY_ENV = "BIFROST_API_KEY"
const BASE_URL_ENV = "BIFROST_BASE_URL"
const CONFIG_PATH_ENV = "BIFROST_CONFIG_PATH"
const DEFAULT_REFRESH_MS = 10 * 60 * 1000

type Listing = {
  id: string
  created?: number
  owned_by?: string
  context_length?: number | null
  max_input_tokens?: number | null
  max_output_tokens?: number | null
  architecture?: {
    input_modalities?: string[] | null
    output_modalities?: string[] | null
  } | null
  pricing?: {
    prompt?: string | number | null
    completion?: string | number | null
    input_cache_read?: string | number | null
    input_cache_write?: string | number | null
  } | null
}

type StoredSettings = {
  refreshIntervalMs?: number
  baseURL?: string
}

type PricingOverride = {
  pattern: string
  match_type?: string
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
}

type Summary = {
  id: string
  name: string
  enabled: boolean
  context: number
  input: number
  output: number
  cost: string
  modalities: string
}

type Rule = {
  test: (id: string, basename: string) => boolean
  name?: (id: string, basename: string) => string
  limit?: { context: number; input?: number; output: number }
  input?: string[]
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  reasoning?: Record<string, unknown>
  tools?: boolean
}

const catalogIDs: Record<string, string> = {
  bedrock: "amazon-bedrock",
  fireworks: "fireworks-ai",
  gemini: "google",
  "opencode-zen": "opencode",
  vertex: "google-vertex",
}
const makers = ["openai", "anthropic", "google", "xai", "mistral", "deepseek"]
const nonChat = /embed|rerank|moderation|whisper|transcri|tts|dall-e|image|audio|realtime|speech|container/i

const RULES: Rule[] = [
  {
    test: (id, basename) => id.toUpperCase().startsWith("DEPLOY/") && /^deepseek-v\d+(?:\.\d+)*-flash(?:-\d+)?$/i.test(basename),
    limit: { context: 1_000_000, input: 1_000_000, output: 32_000 },
    input: ["text", "image"],
    tools: true,
    cost: { input: 0.1, output: 0.35, cacheRead: 0.003, cacheWrite: 0.1 },
    reasoning: { supported: true, effort: ["low", "medium", "high"], toggle: true },
  },
  {
    test: (id, basename) => id.toUpperCase().startsWith("DEPLOY/") && /^glm-\d+(?:\.\d+)*-flash$/i.test(basename),
    limit: { context: 1_000_000, input: 1_000_000, output: 32_000 },
    input: ["text", "image", "video"],
    tools: true,
    cost: { input: 0.05, output: 0.17, cacheRead: 0.01, cacheWrite: 0.05 },
    reasoning: { supported: true, effort: ["low", "medium", "high"] },
  },
]

function expandPath(input: string) {
  if (input === "~") return homedir()
  if (input.startsWith("~/")) return join(homedir(), input.slice(2))
  return input
}

function resolveRoot(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined
  const raw = input.trim()
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "").replace(/\/v1$/, "")
  } catch {
    return undefined
  }
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

function round(value: number) {
  return Math.round(value * 1e9) / 1e9
}

function perMillion(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? round(n * 1e6) : undefined
}

function asNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function prettyName(bare: string) {
  const special: Record<string, string> = {
    deepseek: "DeepSeek",
    glm: "GLM",
    gpt: "GPT",
    llm: "LLM",
    ai: "AI",
    qwen: "Qwen",
  }
  return bare
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase()
      if (special[lower]) return special[lower]
      if (/^v?\d+(?:\.\d+)*$/i.test(part)) return part.toUpperCase()
      if (part.length <= 3 && part === lower) return part.toUpperCase()
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(" ")
}

function deployName(basename: string) {
  let match = basename.match(/^deepseek-v(\d+(?:\.\d+)*)-flash(?:-(\d+))?$/i)
  if (match) return `DeepSeek V${match[1]} Flash${match[2] ? ` ${match[2]}` : ""}`
  match = basename.match(/^glm-(\d+(?:\.\d+)*)-flash$/i)
  if (match) return `GLM-${match[1]} Flash`
  return prettyName(basename)
}

function ruleFor(id: string, basename: string) {
  const rule = RULES.find((candidate) => candidate.test(id, basename))
  if (!rule) return undefined
  const name = deployName(basename)
  return { rule, name }
}

function matchesPattern(pattern: string, value: string, matchType?: string) {
  if (!pattern) return false
  if (matchType === "wildcard" || pattern.includes("*")) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
    try {
      return new RegExp(`^${escaped}$`, "i").test(value)
    } catch {
      return false
    }
  }
  return pattern.toLowerCase() === value.toLowerCase()
}

function loadPricingOverrides(configPath: string): PricingOverride[] {
  if (!configPath) return []
  try {
    const raw = readFileSync(expandPath(configPath), "utf8")
    const parsed = JSON.parse(raw)
    const list = parsed?.governance?.pricing_overrides
    if (!Array.isArray(list)) return []
    const out: PricingOverride[] = []
    for (const item of list) {
      if (!item || typeof item.pattern !== "string") continue
      let patch = item.pricing_patch ?? item.patch
      if (typeof patch === "string") {
        try {
          patch = JSON.parse(patch)
        } catch {
          patch = undefined
        }
      }
      if (!patch || typeof patch !== "object") continue
      out.push({
        pattern: item.pattern,
        match_type: typeof item.match_type === "string" ? item.match_type : undefined,
        input: perMillion(patch.input_cost_per_token),
        output: perMillion(patch.output_cost_per_token),
        cacheRead: perMillion(patch.cache_read_input_token_cost),
        cacheWrite:
          perMillion(patch.cache_creation_input_token_cost) ??
          perMillion(patch.cache_write_input_token_cost),
      })
    }
    return out
  } catch {
    return []
  }
}

function pricingOverrideFor(overrides: PricingOverride[], id: string) {
  const withoutPrefix = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id
  return overrides.find(
    (item) => matchesPattern(item.pattern, id, item.match_type) || matchesPattern(item.pattern, withoutPrefix, item.match_type),
  )
}

function pricingFromListing(item: Listing) {
  const input = perMillion(item.pricing?.prompt)
  const output = perMillion(item.pricing?.completion)
  if (input === undefined || output === undefined) return undefined
  return {
    input,
    output,
    cacheRead: perMillion(item.pricing?.input_cache_read) ?? input,
    cacheWrite: perMillion(item.pricing?.input_cache_write) ?? input,
  }
}

function lookupCatalog(editor: any, prefix: string | undefined, bare: string) {
  const own = prefix ? (catalogIDs[prefix.toLowerCase()] ?? prefix.toLowerCase()) : undefined
  const names = [...(own ? [own] : []), ...makers.filter((maker) => maker !== own)]
  for (const name of names) {
    const record = editor.get(Provider.ID.make(name))
    const model = record?.models?.get(bare)
    if (model && model.enabled !== false) return model
  }
  return undefined
}

function buildModels(
  providerID: any,
  listings: Listing[],
  editor: any,
  disabled: Set<string>,
  pricingOverrides: PricingOverride[],
) {
  const models: any[] = []
  for (const item of listings) {
    if (!item || typeof item.id !== "string") continue
    const id = item.id
    const slash = id.indexOf("/")
    const prefix = slash > 0 ? id.slice(0, slash) : undefined
    const bare = slash > 0 ? id.slice(slash + 1) : id
    const basename = bare.split("/").pop() ?? bare
    const known: any = lookupCatalog(editor, prefix, basename)
    const outputs = item.architecture?.output_modalities
    if (known ? known.type !== undefined && known.type !== "chat" : nonChat.test(basename) || (outputs && !outputs.includes("text"))) {
      continue
    }
    const base: any = { ...Model.Info.default(providerID, Model.ID.make(id)) }
    const matched = ruleFor(id, basename)
    const rule = matched?.rule

    let limit: any = { ...(base.limit ?? { context: 200000, output: 32000 }) }
    if (known?.limit) limit = { ...known.limit }
    if (rule?.limit) {
      if (!known?.limit) {
        limit.context = rule.limit.context
        limit.output = rule.limit.output
        if (rule.limit.input !== undefined) limit.input = rule.limit.input
      }
    }
    if (positive(item.context_length)) limit.context = positive(item.context_length)!
    if (positive(item.max_input_tokens)) limit.input = positive(item.max_input_tokens)!
    if (positive(item.max_output_tokens)) limit.output = positive(item.max_output_tokens)!

    const capabilities: any = {
      tools: true,
      input: ["text"],
      output: ["text"],
      ...(known?.capabilities ?? {}),
    }
    if (rule) {
      if (rule.tools !== undefined) capabilities.tools = rule.tools
      if (rule.input && !known?.capabilities) capabilities.input = [...rule.input]
      if (rule.reasoning && !capabilities.reasoning) capabilities.reasoning = rule.reasoning
    }
    const modalities = item.architecture?.input_modalities
    if (Array.isArray(modalities) && modalities.length > 0) {
      const allowed = modalities.filter((value) => typeof value === "string" && value.length > 0)
      if (allowed.length > 0) capabilities.input = allowed
    }
    if (!Array.isArray(capabilities.input) || capabilities.input.length === 0) capabilities.input = ["text"]
    if (!Array.isArray(capabilities.output) || capabilities.output.length === 0) capabilities.output = ["text"]

    let costInput: number | undefined
    let costOutput: number | undefined
    let costRead: number | undefined
    let costWrite: number | undefined
    const knownCost = known?.cost?.[0]
    if (knownCost) {
      costInput = asNumber(knownCost.input)
      costOutput = asNumber(knownCost.output)
      costRead = asNumber(knownCost.cache?.read)
      costWrite = asNumber(knownCost.cache?.write)
    }
    const listedCost = pricingFromListing(item)
    if (listedCost) {
      costInput = listedCost.input
      costOutput = listedCost.output
      costRead = listedCost.cacheRead
      costWrite = listedCost.cacheWrite
    }
    const override = pricingOverrideFor(pricingOverrides, id)
    if (override) {
      if (override.input !== undefined) costInput = override.input
      if (override.output !== undefined) costOutput = override.output
      if (override.cacheRead !== undefined) costRead = override.cacheRead
      if (override.cacheWrite !== undefined) costWrite = override.cacheWrite
    }
    if (rule?.cost) {
      if (costInput === undefined) costInput = rule.cost.input
      if (costOutput === undefined) costOutput = rule.cost.output
      if (costRead === undefined) costRead = rule.cost.cacheRead
      if (costWrite === undefined) costWrite = rule.cost.cacheWrite
    }
    const cost: any[] = []
    if (costInput !== undefined && costOutput !== undefined) {
      const fallbackWrite = costInput
      cost.push({
        input: costInput,
        output: costOutput,
        cache: {
          read: costRead ?? costInput,
          write: costWrite ?? fallbackWrite,
        },
      })
    }

    const model: any = {
      ...base,
      id: Model.ID.make(id),
      modelID: Model.ID.make(id),
      providerID,
      name: known && prefix ? `${known.name} (${prefix})` : matched?.name ?? (known?.name ?? prettyName(basename)),
      capabilities,
      limit,
      cost,
      enabled: !disabled.has(id),
    }
    if (known) {
      if (known.family) model.family = known.family
      if (known.status) model.status = known.status
      if (known.time) model.time = { ...known.time }
      if (Array.isArray(known.variants)) model.variants = structuredClone(known.variants)
    }
    if (!Array.isArray(model.variants) || model.variants.length === 0) {
      const efforts = Array.isArray(rule?.reasoning?.effort)
        ? (rule!.reasoning!.effort as unknown[]).filter((value): value is string => typeof value === "string" && value.length > 0)
        : []
      if (efforts.length > 0) {
        model.variants = efforts.map((effort) => ({
          id: typeof Model.VariantID?.make === "function" ? Model.VariantID.make(effort) : effort,
          settings: { reasoningEffort: effort },
        }))
      }
    }
    models.push(model)
  }
  return applyFriendlyAliases(models, disabled)
}

// DEPLOY/... IDs are long and versioned (for example
// DEPLOY/deepseek-ai/deepseek-v4.1-flash-1214). Expose the newest version under
// a stable short ID such as deepseek-v4.1-flash (still routing with the full
// gateway model ID) so old sessions keep working without listing duplicates.
function applyFriendlyAliases(models: any[], disabled: Set<string>) {
  const existing = new Set(models.map((model) => String(model.id)))
  const chosen = new Map<string, { model: any; score: string }>()
  for (const model of models) {
    const id = String(model.id)
    if (!id.toUpperCase().startsWith("DEPLOY/")) continue
    const basename = id.split("/").pop() ?? id
    const alias = basename.replace(/-\d{4,8}$/, "")
    if (!alias || alias === id || existing.has(alias)) continue
    const current = chosen.get(alias)
    if (!current || id > current.score) chosen.set(alias, { model, score: id })
  }
  for (const [alias, { model }] of chosen) {
    const fullID = String(model.id)
    model.modelID = model.modelID ?? Model.ID.make(fullID)
    model.id = Model.ID.make(alias)
    model.enabled = !disabled.has(alias) && !disabled.has(fullID)
  }
  return models
}

function formatCost(cost: any[]) {
  const entry = cost?.[0]
  if (!entry) return ""
  const fmt = (value: unknown) => {
    const n = Number(value)
    return Number.isFinite(n) ? `$${n}` : "?"
  }
  return `${fmt(entry.input)} in / ${fmt(entry.output)} out / ${fmt(entry.cache?.read)} cache`
}

function summarize(models: any[]): Summary[] {
  return models.map((model) => ({
    id: String(model.id),
    name: String(model.name ?? model.id),
    enabled: model.enabled !== false,
    context: Number(model.limit?.context ?? 0),
    input: Number(model.limit?.input ?? model.limit?.context ?? 0),
    output: Number(model.limit?.output ?? 0),
    cost: formatCost(model.cost ?? []),
    modalities: Array.isArray(model.capabilities?.input) ? model.capabilities.input.join(", ") : "text",
  }))
}

export default Plugin.define({
  id: "bifrost.provider",
  async setup(ctx: any) {
    const options = (ctx.options ?? {}) as Record<string, unknown>
    const optionBaseURL = typeof options.baseURL === "string" ? resolveRoot(options.baseURL) : undefined
    const optionRefresh = positive(options.refreshIntervalMs)
    const configPath =
      typeof options.bifrostConfigPath === "string"
        ? options.bifrostConfigPath
        : process.env[CONFIG_PATH_ENV] || join(homedir(), "bifrost", "data", "config.json")

    const stored = ((await ctx.storage.get("settings")) as StoredSettings | undefined) ?? {}
    const disabledList = ((await ctx.storage.get("disabled")) as string[] | undefined) ?? []
    const disabled = new Set<string>(Array.isArray(disabledList) ? disabledList.filter((v) => typeof v === "string") : [])

    let refreshIntervalMs = clampInterval(optionRefresh ?? stored.refreshIntervalMs ?? DEFAULT_REFRESH_MS)
    let storedBaseURL = typeof stored.baseURL === "string" ? stored.baseURL : undefined
    let formDefaultURL = defaultRoot()
    let pricingOverrides: PricingOverride[] = []
    let rpcRegistration: any
    let emitChanged: () => Promise<void> = async () => {}

    const state: {
      baseURL: string
      connection: any
      listings: Listing[]
      summary: Summary[]
      lastRefresh: number
      lastError: string
      keySource: string
      root: string | undefined
    } = {
      baseURL: "",
      connection: undefined,
      listings: [],
      summary: [],
      lastRefresh: 0,
      lastError: "",
      keySource: "none",
      root: undefined,
    }

    function clampInterval(value: unknown) {
      const n = Number(value)
      if (!Number.isFinite(n)) return DEFAULT_REFRESH_MS
      return Math.min(Math.max(Math.floor(n), 1000), 24 * 60 * 60 * 1000)
    }

    function configuredRoots() {
      return {
        option: optionBaseURL,
        env: resolveRoot(process.env[BASE_URL_ENV]),
        stored: resolveRoot(storedBaseURL),
        fallback: resolveRoot(DEFAULT_BASE_URL),
      }
    }

    function defaultRoot() {
      const roots = configuredRoots()
      return roots.stored ?? roots.option ?? roots.env ?? roots.fallback ?? resolveRoot(DEFAULT_BASE_URL)!
    }

    async function getAccess() {
      const integrationID: any = INTEGRATION_ID
      let connection: any
      let credential: any
      try {
        connection = await ctx.integration.connection.active(integrationID)
        if (connection) {
          credential = await ctx.integration.connection.resolve(connection).catch(() => undefined)
        }
      } catch {
        connection = undefined
        credential = undefined
      }
      const connectionKey = credential?.type === "key" ? credential.key : undefined
      const envKey = process.env[KEY_ENV]
      const key = connectionKey ?? envKey
      let source = "none"
      if (connectionKey) {
        source = connection?.type === "env" ? `env ${connection.name ?? KEY_ENV}` : "saved (/connect)"
      } else if (envKey) {
        source = `env ${KEY_ENV}`
      }
      const credentialURL = credential?.type === "key" && typeof credential.metadata?.baseURL === "string" ? credential.metadata.baseURL : undefined
      const root =
        resolveRoot(credentialURL) ??
        resolveRoot(storedBaseURL) ??
        optionBaseURL ??
        resolveRoot(process.env[BASE_URL_ENV]) ??
        resolveRoot(DEFAULT_BASE_URL)
      return { connection, credential, key, source, root, credentialURL }
    }

    async function fetchModels(root: string, key: string | undefined, signal: AbortSignal) {
      const found = new Map<string, Listing>()
      let token: string | undefined
      for (let page = 0; page < 20; page++) {
        const url = new URL(`${root}/v1/models`)
        if (token) url.searchParams.set("page_token", token)
        const headers: Record<string, string> = { accept: "application/json", "user-agent": "opencode-bifrost-provider/1.0" }
        if (key) headers["x-bf-vk"] = key
        const response = await fetchWithTimeout(url.toString(), { headers }, 15000, signal)
        if (!response.ok) {
          let reason = ""
          try {
            const body: any = await response.json()
            reason = body?.error?.message ? `: ${body.error.message}` : ""
          } catch {}
          throw new Error(`Bifrost HTTP ${response.status}${reason}`)
        }
        const body: any = await response.json()
        const items = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
        for (const raw of items) {
          if (!raw || typeof raw.id !== "string" || !raw.id) continue
          found.set(raw.id, raw as Listing)
        }
        token = typeof body?.next_page_token === "string" && body.next_page_token ? body.next_page_token : undefined
        if (!token) break
      }
      return Array.from(found.values())
    }

    async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outer: AbortSignal) {
      const controller = new AbortController()
      const onAbort = () => controller.abort(outer.reason)
      if (outer.aborted) controller.abort(outer.reason)
      else outer.addEventListener("abort", onAbort, { once: true })
      const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs)
      try {
        return await fetch(url, { ...init, signal: controller.signal })
      } finally {
        clearTimeout(timer)
        outer.removeEventListener("abort", onAbort)
      }
    }

    let refreshing: Promise<boolean> | undefined
    async function refreshNow(reason: string): Promise<boolean> {
      if (refreshing) {
        await refreshing.catch(() => {})
        return state.lastError === ""
      }
      const abortController = new AbortController()
      refreshing = (async () => {
        try {
          const access = await getAccess()
          const baseURL = access.root ? `${access.root}/v1` : ""
          state.keySource = access.source
          state.root = access.root
          state.connection = access.connection
          if (baseURL) state.baseURL = baseURL
          formDefaultURL = access.root ?? defaultRoot()
          pricingOverrides = loadPricingOverrides(configPath)
          if (!access.root) {
            state.lastError = "No Bifrost gateway URL is configured"
            return false
          }
          const listings = await fetchModels(access.root, access.key, abortController.signal)
          state.listings = listings
          state.baseURL = `${access.root}/v1`
          state.lastRefresh = Date.now()
          state.lastError = ""
          return true
        } catch (error: any) {
          state.lastError = String(error?.message ?? error ?? "Unknown error")
          return false
        } finally {
          try {
            await ctx.provider.reload()
          } catch (error) {
            console.error("bifrost-provider: provider reload failed", error)
          }
          try {
            await emitChanged()
          } catch {}
        }
      })()
      try {
        return await refreshing
      } finally {
        refreshing = undefined
      }
    }

    // 1. Make Bifrost visible in /connect (saved virtual key + gateway URL form, or env key).
    await ctx.integration.transform((editor: any) => {
      editor.update(INTEGRATION_ID, (integration: any) => {
        integration.name = "Bifrost"
      })
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: {
          type: "key",
          label: "Bifrost virtual key",
          form: [
            {
              type: "string",
              key: "baseURL",
              title: "Bifrost gateway URL",
              description: "Base URL of your Bifrost server (with or without /v1).",
              placeholder: "http://127.0.0.1:8080/v1",
              default: formDefaultURL,
              pattern: "^https?://\\S+$",
              required: false,
            },
          ],
        },
      })
      // BIFROST_API_KEY is still used as a fallback by getAccess(), but we
      // don't register a separate env connection: when the key is also saved
      // via /connect, OpenCode lists Bifrost twice (stored + environment).
    })

    // 2. Register the provider from the current discovered inventory.
    await ctx.provider.transform((editor: any) => {
      const providerID = Provider.ID.make(PROVIDER_ID)
      const existing = editor.get(providerID)
      if (existing) editor.remove(providerID)
      if (!state.baseURL) return
      const models = buildModels(providerID, state.listings, editor, disabled, pricingOverrides)
      state.summary = summarize(models)
      const info = {
        ...Provider.Info.empty(providerID),
        name: "Bifrost",
        integrationID: Integration.ID.make(INTEGRATION_ID),
        activation: "enabled",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: state.baseURL, provider: PROVIDER_ID },
      }
      editor.add({
        info,
        models,
        ...(state.connection ? { sourceConnection: state.connection } : {}),
      })
    })

    // 3. RPC for the TUI /provider command.
    rpcRegistration = await ctx.rpc.register(BifrostRpc, {
      state: async () => {
        const access = await getAccess()
        return {
          connected: access.source !== "none",
          keySource: access.source,
          baseURL: access.root ? `${access.root}/v1` : "",
          lastRefresh: state.lastRefresh,
          lastError: state.lastError,
          refreshIntervalMs,
          models: state.summary,
        }
      },
      refresh: async () => {
        const ok = await refreshNow("rpc")
        return {
          ok,
          count: state.listings.length,
          baseURL: state.baseURL,
          error: ok ? "" : state.lastError,
        }
      },
      setModelEnabled: async (input: unknown) => {
        const data = input as { id?: unknown; enabled?: unknown }
        if (typeof data?.id !== "string" || typeof data?.enabled !== "boolean") {
          throw new Error("Invalid input: expected { id: string, enabled: boolean }")
        }
        if (data.enabled) disabled.delete(data.id)
        else disabled.add(data.id)
        await ctx.storage.set("disabled", Array.from(disabled))
        await ctx.provider.reload()
        try {
          await emitChanged()
        } catch {}
        return {}
      },
      setSettings: async (input: unknown) => {
        const data = (input ?? {}) as { refreshIntervalMs?: unknown; baseURL?: unknown }
        const next: StoredSettings = { ...stored }
        let changedURL = false
        if (data.refreshIntervalMs !== undefined) {
          const interval = Number(data.refreshIntervalMs)
          if (!Number.isFinite(interval)) throw new Error("Invalid refreshIntervalMs")
          refreshIntervalMs = clampInterval(interval)
          next.refreshIntervalMs = refreshIntervalMs
        }
        if (data.baseURL !== undefined) {
          if (typeof data.baseURL !== "string") throw new Error("Invalid baseURL")
          const trimmed = data.baseURL.trim()
          if (!trimmed) {
            delete next.baseURL
            storedBaseURL = undefined
            changedURL = true
          } else {
            const root = resolveRoot(trimmed)
            if (!root) throw new Error("Invalid Bifrost gateway URL")
            next.baseURL = root
            storedBaseURL = root
            changedURL = true
          }
        }
        await ctx.storage.set("settings", next)
        applyInterval()
        formDefaultURL = defaultRoot()
        try {
          await ctx.integration.reload()
        } catch {}
        if (changedURL) await refreshNow("settings")
        else {
          await ctx.provider.reload()
          try {
            await emitChanged()
          } catch {}
        }
        return {}
      },
    })
    emitChanged = async () => {
      try {
        await rpcRegistration?.events?.emit("changed", {})
      } catch {}
    }

    // 4. Bifrost reads virtual keys from x-bf-vk; the OpenAI-compatible package sends a Bearer token.
    const hookRegistration = await ctx.session.hook(
      "http.request",
      (event: any) => {
        const auth = event?.request?.headers?.get?.("authorization")
        if (!auth || !auth.startsWith("Bearer ")) return
        const key = auth.slice("Bearer ".length).trim()
        if (!key) return
        event.request.headers.delete("authorization")
        event.request.headers.set("x-bf-vk", key)
      },
      { providerID: PROVIDER_ID },
    )

    // 5. Watch config / credential changes and refresh periodically.
    const eventController = new AbortController()
    let debounceTimer: ReturnType<typeof setTimeout> | undefined
    void (async () => {
      try {
        const types = ["config.updated", "integration.updated", "credential.updated", "credential.switched"] as any
        for await (const event of ctx.event.subscribe({ types, signal: eventController.signal })) {
          if (debounceTimer) clearTimeout(debounceTimer)
          debounceTimer = setTimeout(() => {
            void refreshNow(`event:${event?.type ?? "unknown"}`)
          }, 350)
        }
      } catch (error: any) {
        if (!eventController.signal.aborted) {
          console.error("bifrost-provider: event subscription ended", error?.message ?? error)
        }
      }
    })()

    let timer: ReturnType<typeof setInterval> | undefined
    function applyInterval() {
      if (timer) clearInterval(timer)
      timer = setInterval(() => {
        void refreshNow("interval")
      }, refreshIntervalMs)
    }
    applyInterval()

    await refreshNow("startup")

    return () => {
      eventController.abort()
      if (debounceTimer) clearTimeout(debounceTimer)
      if (timer) clearInterval(timer)
      void hookRegistration?.dispose?.()
      void rpcRegistration?.dispose?.()
    }
  },
})
