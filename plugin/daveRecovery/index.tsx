import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

import { DAVE_FIND, DAVE_REPLACEMENTS } from "./core/patches.ts";
import { armFault, flux, guard, patchStatus, startRuntime, stopRuntime } from "./runtime.ts";
import { HistoryList } from "./ui/HistoryList.tsx";

const settings = definePluginSettings({
    inPlacePresentation: {
        type: OptionType.SELECT,
        description: "How an in-place recovery is shown",
        options: [
            { label: "Notification", value: "notification", default: true },
            { label: "Modal", value: "modal" },
            { label: "Silent", value: "silent" },
        ],
    },
    restoreTimeoutSeconds: {
        type: OptionType.NUMBER,
        description: "Seconds to wait for in-place recovery before reloading",
        default: 15,
    },
    inPlaceLimit: {
        type: OptionType.NUMBER,
        description: "In-place recoveries allowed per page load before reloading",
        default: 3,
    },
    history: {
        type: OptionType.COMPONENT,
        component: () => <HistoryList />,
    },
});

export default definePlugin({
    name: "DaveRecovery",
    description: "Recovers voice calls from Discord's libdave (DAVE E2EE) WASM aborts without a manual restart",
    authors: [{ name: "Cycle Five", id: 0n }],
    settings,
    patches: [{ find: DAVE_FIND, replacement: DAVE_REPLACEMENTS.map(r => ({ ...r })) }],
    flux,
    start() {
        startRuntime({
            presentation: () => settings.store.inPlacePresentation as "notification" | "modal" | "silent",
            restoreTimeoutSeconds: () => settings.store.restoreTimeoutSeconds,
            inPlaceLimit: () => settings.store.inPlaceLimit,
        });
    },
    stop: stopRuntime,
    guard,
    armFault,
    patchStatus,
});
