import * as DataStore from "@api/DataStore";
import { React } from "@webpack/common";

import type { Incident } from "../core/types.ts";

export const HISTORY_KEY = "DaveRecovery_history";

export function HistoryList() {
    const [items, setItems] = React.useState<Incident[] | null>(null);
    React.useEffect(() => {
        DataStore.get<Incident[]>(HISTORY_KEY).then(v => setItems(v ?? []), () => setItems([]));
    }, []);

    if (items === null) return null;
    if (items.length === 0) return <div>No incidents</div>;
    return (
        <table style={{ width: "100%", textAlign: "left" }}>
            <thead>
                <tr><th>Time</th><th>Site</th><th>Path</th><th>Outcome</th><th>ms</th></tr>
            </thead>
            <tbody>
                {items.map(i => (
                    <tr key={`${i.at}-${i.id}`}>
                        <td>{new Date(i.at).toLocaleString()}</td>
                        <td>{i.site}</td>
                        <td>{i.path}</td>
                        <td>{i.outcome}</td>
                        <td>{i.ms ?? "-"}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}
