import type { RenderModalProps } from "@vencord/discord-types";
import { closeModal, Modal, openModal, React } from "@webpack/common";

export const STAGES = ["DAVE Decryption Discrepancy Detected", "Remediating…", "Restored"] as const;

interface StageState {
    stage: 0 | 1 | 2;
    /** Replaces the label of the current stage (cooldown / unconfirmed copy). */
    note: string | null;
}

let state: StageState = { stage: 1, note: null };
let modalKey: string | null = null;
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

function emit() {
    for (const fn of listeners) fn();
}

/** Open the modal at `stage`, or advance it if already open. */
export function showStage(stage: 0 | 1 | 2, note: string | null = null) {
    state = { stage, note };
    if (modalKey === null) {
        modalKey = openModal(props => (
            <StageModal props={props} onClose={() => { modalKey = null; props.onClose(); }} />
        ), { onCloseCallback: () => { modalKey = null; } });
    }
    emit();
}

/** Close the modal if it is open (nothing to recover, so nothing to show). */
export function closeStage() {
    if (modalKey === null) return;
    const key = modalKey;
    modalKey = null;
    closeModal(key);
}

export function StageModal({ props, onClose }: { props: RenderModalProps; onClose(): void; }) {
    const s = React.useSyncExternalStore(subscribe, () => state);
    return (
        <Modal
            {...props}
            onClose={onClose}
            title="DaveRecovery"
            actions={[{ text: "Close", variant: "secondary", onClick: onClose }]}
        >
            <ol style={{ listStyle: "none", padding: 0, margin: "12px 0" }}>
                {STAGES.map((label, i) => (
                    <li key={label} style={{
                        padding: "6px 0",
                        fontWeight: i === s.stage ? 700 : 400,
                        opacity: i === s.stage ? 1 : 0.5,
                    }}>
                        {i === s.stage ? "▶ " : "  "}{i === s.stage && s.note !== null ? s.note : label}
                    </li>
                ))}
            </ol>
        </Modal>
    );
}
