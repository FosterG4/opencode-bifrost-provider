import { Plugin } from "@opencode/plugin/tui"
import { BifrostRpc } from "./rpc.ts"

export default Plugin.define({
  id: "bifrost.provider.tui",
  setup(context: any) {
    const rpc = () => context.client.rpc(BifrostRpc)

    const location = () => context.location ?? context.data.location.default()

    const invalidate = () => {
      try {
        const loc = location()
        context.data.location.provider.invalidate(loc)
        context.data.location.model.invalidate(loc)
      } catch {}
    }

    const toast = (message: string, variant: "info" | "success" | "warning" | "error" = "info") => {
      try {
        context.ui.toast.show({ title: "Bifrost", message, variant, duration: 3500 })
      } catch {}
    }

    const searchOptions = (query: string, options: readonly any[]) => {
      const needle = String(query ?? "").toLowerCase().trim()
      if (!needle) return options
      return options.filter((option) => {
        const haystack = `${option.title ?? ""} ${option.description ?? ""} ${option.category ?? ""}`.toLowerCase()
        return haystack.includes(needle)
      })
    }

    const manageModels = async () => {
      while (true) {
        let state: any
        try {
          state = await rpc().state({})
        } catch (error: any) {
          toast(`Could not read Bifrost state: ${error?.message ?? error}`, "error")
          return
        }
        const models = Array.isArray(state.models) ? state.models : []
        if (models.length === 0) {
          await context.ui.dialog.alert({
            title: "Bifrost models",
            message:
              "No models discovered yet.\n\nCheck that Bifrost is reachable and the key is set with /connect → Bifrost, then run Refresh models now." +
              (state.lastError ? `\n\nLast error: ${state.lastError}` : ""),
          })
          return
        }
        const options = [
          { title: "← Back", value: "__back", category: "Actions" },
          ...models
            .slice()
            .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)))
            .map((model: any) => ({
              title: `${model.enabled ? "✓" : "○"} ${model.name}`,
              value: String(model.id),
              description: [
                model.enabled ? "enabled" : "disabled",
                `ctx ${model.context}`,
                `out ${model.output}`,
                model.cost || "no pricing",
                model.modalities,
                model.id,
              ].join(" · "),
              category: model.enabled ? "Enabled" : "Disabled",
            })),
        ]
        const pick = await context.ui.dialog.select({
          title: `Bifrost models (${models.filter((m: any) => m.enabled).length}/${models.length} enabled)`,
          placeholder: "Select a model to toggle enabled/disabled",
          options,
          search: searchOptions,
        })
        if (!pick || pick === "__back") return
        const current = models.find((model: any) => String(model.id) === String(pick))
        if (!current) continue
        try {
          await rpc().setModelEnabled({ id: String(current.id), enabled: !current.enabled })
          invalidate()
          toast(`${current.name} ${current.enabled ? "disabled" : "enabled"}`, "success")
        } catch (error: any) {
          toast(`Failed to update model: ${error?.message ?? error}`, "error")
        }
      }
    }

    const editSettings = async () => {
      let state: any
      try {
        state = await rpc().state({})
      } catch (error: any) {
        toast(`Could not read Bifrost state: ${error?.message ?? error}`, "error")
        return
      }
      const currentMinutes = Math.max(1, Math.round((Number(state.refreshIntervalMs) || 600000) / 60000))
      const minutesInput = await context.ui.dialog.prompt({
        title: "Model refresh interval (minutes)",
        description: "How often OpenCode re-reads /v1/models from Bifrost.",
        placeholder: String(currentMinutes),
        value: String(currentMinutes),
      })
      if (minutesInput === undefined) return
      const minutes = Number(String(minutesInput).trim())
      if (!Number.isFinite(minutes) || minutes < 1) {
        toast("Refresh interval must be at least 1 minute", "error")
        return
      }
      const baseURLInput = await context.ui.dialog.prompt({
        title: "Fallback Bifrost gateway URL",
        description: "Used when the /connect credential does not include a gateway URL. Leave empty to reset to the default.",
        placeholder: state.baseURL || "http://127.0.0.1:8080",
        value: state.baseURL || "",
      })
      if (baseURLInput === undefined) return
      try {
        await rpc().setSettings({
          refreshIntervalMs: Math.round(minutes * 60000),
          baseURL: String(baseURLInput).trim(),
        })
        invalidate()
        toast("Bifrost settings saved", "success")
      } catch (error: any) {
        toast(`Failed to save settings: ${error?.message ?? error}`, "error")
      }
    }

    const showStatus = async () => {
      let state: any
      try {
        state = await rpc().state({})
      } catch (error: any) {
        toast(`Could not read Bifrost state: ${error?.message ?? error}`, "error")
        return
      }
      const models = Array.isArray(state.models) ? state.models : []
      const enabled = models.filter((model: any) => model.enabled).length
      const lines = [
        `Key source: ${state.keySource || "none"}`,
        `Gateway: ${state.baseURL || "(not set)"}`,
        `Models: ${models.length} (${enabled} enabled)`,
        `Refresh interval: ${Math.max(1, Math.round((Number(state.refreshIntervalMs) || 0) / 60000))} min`,
        `Last refresh: ${state.lastRefresh ? new Date(state.lastRefresh).toLocaleString() : "never"}`,
        `Last error: ${state.lastError || "none"}`,
        "",
        "Add or change the virtual key with /connect → Bifrost.",
      ]
      await context.ui.dialog.alert({ title: "Bifrost status", message: lines.join("\n") })
    }

    const openMenu = async () => {
      while (true) {
        let state: any
        try {
          state = await rpc().state({})
        } catch (error: any) {
          toast(`Could not read Bifrost state: ${error?.message ?? error}`, "error")
          return
        }
        const models = Array.isArray(state.models) ? state.models : []
        const enabled = models.filter((model: any) => model.enabled).length
        const choice = await context.ui.dialog.select({
          title: "Bifrost provider",
          placeholder: "Select an action",
          options: [
            {
              title: "Refresh models now",
              value: "refresh",
              category: "Actions",
              description: `${models.length} models · last ${state.lastRefresh ? new Date(state.lastRefresh).toLocaleString() : "never"}`,
            },
            {
              title: "Models",
              value: "models",
              category: "Actions",
              description: `${enabled}/${models.length} enabled`,
            },
            {
              title: "Settings",
              value: "settings",
              category: "Actions",
              description: `refresh every ${Math.max(1, Math.round((Number(state.refreshIntervalMs) || 0) / 60000))} min`,
            },
            {
              title: "Status / connection",
              value: "status",
              category: "Actions",
              description: `${state.keySource || "none"} → ${state.baseURL || "no gateway"}`,
            },
            { title: "Exit", value: "exit", category: "Actions" },
          ],
          search: searchOptions,
        })
        if (!choice || choice === "exit") return
        if (choice === "refresh") {
          try {
            const result = await rpc().refresh({})
            invalidate()
            if (result.ok) toast(`Loaded ${result.count} model(s) from ${result.baseURL || "Bifrost"}`, "success")
            else toast(`Refresh failed: ${result.error || "unknown error"}`, "error")
          } catch (error: any) {
            toast(`Refresh failed: ${error?.message ?? error}`, "error")
          }
          continue
        }
        if (choice === "models") {
          await manageModels()
          continue
        }
        if (choice === "settings") {
          await editSettings()
          continue
        }
        if (choice === "status") {
          await showStatus()
          continue
        }
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "bifrost.provider.manage",
          title: "Manage Bifrost provider",
          description: "Refresh Bifrost models, toggle models, and change Bifrost settings",
          group: "Bifrost",
          palette: true,
          slash: { name: "provider" },
          run: () => openMenu(),
        },
      ],
    }))

    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = rpc().events.on("changed", () => invalidate())
    } catch {}
    return () => {
      try {
        unsubscribe?.()
      } catch {}
    }
  },
})
