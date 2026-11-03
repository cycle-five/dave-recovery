import { test } from "node:test";
import assert from "node:assert/strict";
import { DAVE_FIND, DAVE_PATCH_GROUP, DAVE_REPLACEMENTS } from "../../plugin/daveRecovery/core/patches.ts";

// Canonicalise exactly as Vencord does.
const canon = (re: RegExp) => new RegExp(re.source.replaceAll(/(\\*)\\i/g, (m, e) => e.length % 2 === 0 ? `${e}(?:[A-Za-z_$][\\w$]*)` : m.slice(1)), re.flags);

// Verbatim from Discord build 660103 (web.48946ead1e279bd2.js).
const SRC = 'processMLSProposals(e,t){let n=this.mlsSession.ProcessProposals(e);n&&t(n)}prepareMLSCommitTransition(e,t,n){let i=this.mlsSession.ProcessCommit(t),r=null!=i.rosterUpdate;r&&this.prepareSecureFramesRatchets(e,this.mlsSession.GetProtocolVersion()),i.ignored||n(r,this.mlsSession.GetProtocolVersion(),i.rosterUpdate)}processMLSWelcome(e,t,n){let i=this.mlsSession.ProcessWelcome(t);i&&this.prepareSecureFramesRatchets(e,this.mlsSession.GetProtocolVersion()),n(null!=i,this.mlsSession.GetProtocolVersion(),i)}';

// Verbatim module-top-level text from the same build, wrapped so it parses.
const TOP = 'class ej{f(e){(this.emit(K.y.SecureFramesUpdate,e),this.lastSecureFramesStateUpdate=e)}}let eW=new g.Vy("LibDaveManager"),eY=null,eK=null,e$=null,ez={onRuntimeInitialized:()=>{eW.info("DAVE loaded")}};';

function applyAll(src: string): string {
    let out = src;
    for (const r of DAVE_REPLACEMENTS) out = out.replace(canon(r.match), r.replace);
    return out;
}

test("find string", () => { assert.equal(DAVE_FIND, "[TAG] Transition ID "); });
test("four replacements, applied as a group", () => {
    assert.equal(DAVE_REPLACEMENTS.length, 4);
    assert.equal(DAVE_PATCH_GROUP, true);
});
test("marker replacement matches the top-level statement exactly once", () => {
    const r = DAVE_REPLACEMENTS[3];
    assert.equal(TOP.match(new RegExp(canon(r.match).source, "g"))?.length, 1);
    assert.equal(SRC.match(new RegExp(canon(r.match).source, "g")), null);
    assert.ok(applyAll(TOP).includes('this.lastSecureFramesStateUpdate=e)}}$self.markPatched();let eW=new g.Vy("LibDaveManager")'));
});
test("marker rewrite still parses and survives renamed identifiers", () => {
    const applied = applyAll(TOP).replaceAll("$self", "self");
    assert.doesNotThrow(() => new Function(applied));
    const renamed = TOP.replaceAll("eW", "aB").replaceAll("g.Vy", "q.Zz");
    assert.ok(applyAll(renamed).includes("$self.markPatched();let aB=new q.Zz("));
});
test("each guard replacement matches exactly once", () => {
    for (const r of DAVE_REPLACEMENTS.slice(0, 3)) {
        assert.equal(SRC.match(new RegExp(canon(r.match).source, "g"))?.length, 1, String(r.match));
    }
});
test("commit rewrite", () => {
    assert.ok(applyAll(SRC).includes('prepareMLSCommitTransition(e,t,n){let i=$self.guard("commit",e,t,b=>this.mlsSession.ProcessCommit(b)),r=null!=i.rosterUpdate'));
});
test("welcome rewrite", () => {
    assert.ok(applyAll(SRC).includes('processMLSWelcome(e,t,n){let i=$self.guard("welcome",e,t,b=>this.mlsSession.ProcessWelcome(b));'));
});
test("proposals rewrite", () => {
    assert.ok(applyAll(SRC).includes('processMLSProposals(e,t){let n=$self.guard("proposals",null,e,b=>this.mlsSession.ProcessProposals(b));'));
});
test("rewritten module still parses", () => {
    const applied = applyAll(SRC).replaceAll("$self", "self");
    assert.doesNotThrow(() => new Function(`class X{${applied}}`));
});
test("renamed minified identifiers still match", () => {
    const renamed = SRC.replace(/[etni]/g, c => ({ e: "a", t: "o", n: "s", i: "l" })[c]!);
    // Renaming hits letters inside words too; rename only whole-identifier tokens instead.
    const tokens = SRC.replace(/(?<![\w$.])[etni](?![\w$])/g, c => ({ e: "a", t: "o", n: "s", i: "l" })[c]!);
    assert.notEqual(renamed, tokens);
    for (const r of DAVE_REPLACEMENTS.slice(0, 3)) {
        assert.equal(tokens.match(new RegExp(canon(r.match).source, "g"))?.length, 1, String(r.match));
    }
});
