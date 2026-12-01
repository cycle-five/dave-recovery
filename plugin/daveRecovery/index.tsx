import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

import { DAVE_FIND, DAVE_PATCH_GROUP, DAVE_REPLACEMENTS } from "./core/patches.ts";
import { armFault, flux, guard, markPatched, patchStatus, startRuntime, stopRuntime } from "./runtime.ts";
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
        isValid: (v: number) => (Number.isInteger(v) && v >= 5 && v <= 120) || "Enter a whole number of seconds from 5 to 120",
    },
    inPlaceLimit: {
        type: OptionType.NUMBER,
        description: "In-place recoveries allowed per page load before reloading",
        default: 6,
        isValid: (v: number) => (Number.isInteger(v) && v >= 1 && v <= 10) || "Enter a whole number from 1 to 10",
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
    patches: [{ find: DAVE_FIND, group: DAVE_PATCH_GROUP, replacement: DAVE_REPLACEMENTS.map(r => ({ ...r })) }],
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
    markPatched,
});
