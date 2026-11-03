import { ModalCloseButton as CloseButton, ModalContent as Content, ModalFooter as Footer, ModalHeader as Header, ModalRoot as Root, ModalSize, openModal } from "@utils/modal";
import { React } from "@webpack/common";

// @utils/modal types these legacy components as `never`; cast so they can be used as JSX.
const ModalRoot: any = Root, ModalHeader: any = Header, ModalContent: any = Content,
    ModalFooter: any = Footer, ModalCloseButton: any = CloseButton;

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
            <StageModal onClose={() => { modalKey = null; props.onClose(); }} modalProps={props} />
        ));
    }
    emit();
}

export function StageModal({ modalProps, onClose }: { modalProps: any; onClose(): void; }) {
    const s = React.useSyncExternalStore(subscribe, () => state);
    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL}>
            <ModalHeader>
                <span style={{ fontWeight: 600, flex: 1 }}>DaveRecovery</span>
                <ModalCloseButton onClick={onClose} />
            </ModalHeader>
            <ModalContent>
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
            </ModalContent>
            <ModalFooter />
        </ModalRoot>
    );
}
