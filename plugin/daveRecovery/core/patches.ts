export const DAVE_FIND = "[TAG] Transition ID ";

export const DAVE_REPLACEMENTS: ReadonlyArray<{ match: RegExp; replace: string }> = [
    {
        match: /(prepareMLSCommitTransition\((\i),(\i),\i\)\{let \i=)this\.mlsSession\.ProcessCommit\(\3\)/,
        replace: '$1$self.guard("commit",$2,$3,b=>this.mlsSession.ProcessCommit(b))',
    },
    {
        match: /(processMLSWelcome\((\i),(\i),\i\)\{let \i=)this\.mlsSession\.ProcessWelcome\(\3\)/,
        replace: '$1$self.guard("welcome",$2,$3,b=>this.mlsSession.ProcessWelcome(b))',
    },
    {
        match: /(processMLSProposals\((\i),\i\)\{let \i=)this\.mlsSession\.ProcessProposals\(\2\)/,
        replace: '$1$self.guard("proposals",null,$2,b=>this.mlsSession.ProcessProposals(b))',
    },
];
