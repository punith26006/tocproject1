// ===== State =====
let rules = {};
let startSymbol = null;
let inputStr = "";
let simulationSteps = [];
let currentStep = 0;
let autoPlayInterval = null;
let minimizedRules = {};

const isEpsilon = (sym) => sym === 'epsilon' || sym === 'e' || sym === 'ε' || sym === 'ϵ' || sym === '';

// A symbol is a non-terminal if:
//   - it is a single uppercase letter (A-Z), OR
//   - it starts with an uppercase letter and includes a prime (e.g. S'), OR
//   - it is a known LHS in the grammar
// Everything else (lowercase, digits, special chars) is a terminal.
function isNonTerminal(sym, knownNTs) {
    if (!sym || sym.length === 0) return false;
    if (knownNTs && knownNTs.has(sym)) return true;
    // Single uppercase letter
    if (sym.length === 1 && sym >= 'A' && sym <= 'Z') return true;
    // Uppercase letter followed by primes (e.g. S', A'')
    if (sym.length > 1 && sym[0] >= 'A' && sym[0] <= 'Z' && /^[A-Z]'+$/.test(sym)) return true;
    return false;
}

// ===== Progress Bar =====
const tabStepMap = {
    'tab-input': 1,
    'tab-cfg': 2,
    'tab-pda': 3,
    'tab-test': 4
};

function updateProgress(activeTabId) {
    const stepNum = tabStepMap[activeTabId] || 1;
    const fillPercent = (stepNum / 4) * 100;
    document.getElementById('progress-fill').style.width = fillPercent + '%';

    document.querySelectorAll('.progress-dot').forEach(dot => {
        const ds = parseInt(dot.dataset.step);
        dot.classList.remove('active', 'done');
        if (ds < stepNum) dot.classList.add('done');
        else if (ds === stepNum) dot.classList.add('active');
    });
}

// ===== Samples =====
function loadSample(num) {
    const cfgInput = document.getElementById('cfg-input');
    if (num === 1) {
        cfgInput.value = "S -> a S b\nS -> e";
    } else if (num === 2) {
        cfgInput.value = "S -> a S b\nS -> a b";
    } else if (num === 3) {
        cfgInput.value = "S -> ( S )\nS -> S S\nS -> e";
    } else if (num === 4) {
        cfgInput.value = "S -> a S a\nS -> b S b\nS -> c\nS -> e";
    } else if (num === 5) {
        cfgInput.value = "S -> a S b b\nS -> a b b";
    }
    compile();
}

// ===== Compile Pipeline =====
function compile() {
    if (autoPlayInterval) { clearInterval(autoPlayInterval); autoPlayInterval = null; }

    document.querySelectorAll('.tab-bar .tab').forEach(t => t.disabled = false);
    document.getElementById('nav-to-step2').disabled = false;

    rules = {};
    startSymbol = null;
    let cfgText = document.getElementById('cfg-input').value.trim();

    // --- Parse CFG ---
    let lines = cfgText.split('\n');
    let terminals = new Set();
    let nonTerminals = new Set();

    lines.forEach(line => {
        let parts = line.split(/->|→|::=/).map(s => s.trim());
        if (parts.length === 2 && parts[0] !== '') {
            let lhs = parts[0];
            nonTerminals.add(lhs);
            if (!startSymbol) startSymbol = lhs;
            if (!rules[lhs]) rules[lhs] = [];

            let rhsList = parts[1].split('|').map(s => s.trim());
            rhsList.forEach(rhs => {
                let tokens = rhs.split(/\s+/).filter(t => t.length > 0);
                if (tokens.length === 0 || (tokens.length === 1 && isEpsilon(tokens[0]))) {
                    rules[lhs].push([]);
                } else {
                    if (tokens.length === 1 && tokens[0].length > 1) {
                        rules[lhs].push(tokens[0].split(''));
                    } else {
                        rules[lhs].push(tokens);
                    }
                }
            });
        }
    });

    if (!startSymbol) {
        document.getElementById('parsed-preview').style.display = 'block';
        document.getElementById('parsed-grammar-content').innerHTML =
            '<div style="color:var(--danger)">⚠ No valid grammar rules found. Use format: <code>S -> a S b | e</code></div>';
        return;
    }

    // Extract implied terminals
    for (const lhs in rules) {
        rules[lhs].forEach(rhsTokens => {
            rhsTokens.forEach(t => {
                if (!rules[t] && !isEpsilon(t)) terminals.add(t);
            });
        });
    }

    // --- Show parsed grammar preview ---
    let parsedHtml = '';
    for (let lhs in rules) {
        let rhsList = rules[lhs].map(rhs => rhs.length === 0 ? 'ε' : rhs.join(' '));
        parsedHtml += `<div class="parsed-rule"><b>${lhs}</b> → ${rhsList.join(' | ')}</div>`;
    }
    document.getElementById('parsed-grammar-content').innerHTML = parsedHtml;
    document.getElementById('parsed-preview').style.display = 'block';

    // ---------------------------------------------------------------
    // CFG Simplification Pipeline
    // ---------------------------------------------------------------
    // Step A: Epsilon removal (structure-preserving)
    let epsilonFreeRules = removeEpsilon(rules, startSymbol);

    // Step B: Remove useless symbols BEFORE left-recursion elimination
    //         so non-generating NTs don't reach the LR stage.
    let usefulRules = removeUselessSymbols(epsilonFreeRules, startSymbol);

    // Step D: Eliminate left recursion
    let noLeftRecRules = eliminateLeftRecursion(usefulRules);

    // Step E: Run useless-symbol removal AGAIN to clean up any stubs
    //         introduced by left-recursion elimination (e.g. S → [] when
    //         a purely left-recursive NT had no base case).
    let cleanedRules = removeUselessSymbols(noLeftRecRules, startSymbol);

    // Step F: Final minimization — pass startSymbol so ε-production is kept
    minimizedRules = minimizeCFGRules(cleanedRules, startSymbol);
    // ---------------------------------------------------------------

    // --- Page 2: Render CFGs ---
    document.getElementById('simplify-explanation').innerHTML =
        `After removing <b>ε-productions</b> from the original grammar. Structure and unit productions are preserved.`;
    renderCFG(epsilonFreeRules, 'simplified-cfg-list');

    document.getElementById('minimize-explanation').innerHTML =
        `After removing <b>useless symbols</b>, eliminating <b>left recursion</b>, deduplicating rules, and removing self-references.`;
    renderCFG(minimizedRules, 'minimized-cfg-list');

    // --- Page 3: Generate PDA Transitions ---
    // Recompute terminals from minimized grammar (needed for both text and diagram)
    let finalNtSet = new Set(Object.keys(minimizedRules));
    let finalTerminals = new Set();
    for (let lhs in minimizedRules) {
        for (let rhs of minimizedRules[lhs]) {
            for (let s of rhs) {
                if (!finalNtSet.has(s)) finalTerminals.add(s);
            }
        }
    }
    let termsArr = Array.from(finalTerminals).filter(t => !isEpsilon(t));

    // Build proper 3-state PDA transition function text
    let tHtml = `<div><b>States:</b> q₀ (start), q₁ (loop), q₂ (accept)</div>`;
    tHtml += `<div><b>Input Alphabet:</b> {${termsArr.join(', ')}}</div>`;
    tHtml += `<div><b>Stack Alphabet:</b> {${[...Object.keys(minimizedRules), ...termsArr, '$'].join(', ')}}</div>`;
    tHtml += `<div style="margin-top:6px"><b>Transition Function:</b></div>`;

    // 1. Initialization: q₀ → q₁ (push start symbol and $)
    tHtml += `<div><b>δ</b>(q₀, ε, ε) = {(q₁, ${startSymbol}$)}</div>`;

    // 2. Production expansions on q₁ (self-loop: pop NT, push RHS)
    for (const lhs in minimizedRules) {
        let rhsStrings = minimizedRules[lhs].map(rhs =>
            rhs.length === 0 ? "(q₁, ε)" : `(q₁, ${rhs.join('')})`
        );
        tHtml += `<div><b>δ</b>(q₁, ε, ${lhs}) = { ${rhsStrings.join(', ')} }</div>`;
    }

    // 3. Terminal matching on q₁ (self-loop: match input with stack top)
    if (termsArr.length > 0) {
        tHtml += `<div><b>∀</b> a ∈ {${termsArr.join(', ')}}: <b>δ</b>(q₁, a, a) = {(q₁, ε)}</div>`;
    }

    // 4. Acceptance: q₁ → q₂ (pop $ when input consumed)
    tHtml += `<div><b>δ</b>(q₁, ε, $) = {(q₂, ε)}</div>`;

    document.getElementById('transitions-list').innerHTML = tHtml;

    // --- Page 3: Draw PDA Diagram ---
    renderPDADiagram(minimizedRules, termsArr, startSymbol);

    // --- Reset Simulation on Page 4 ---
    simulationSteps = [];
    inputStr = "";
    document.getElementById('btn-step').disabled = true;
    document.getElementById('btn-auto').disabled = true;
    document.getElementById('btn-auto').innerText = "Auto Run";
    document.getElementById('btn-auto').style.background = "";
    document.getElementById('result-status').style.display = "none";
    document.getElementById('btn-reset').disabled = true;
    document.getElementById('tape').innerHTML =
        '<span style="color: var(--text-dim); font-style: italic; margin: auto;">No input loaded</span>';
    document.getElementById('stack').innerHTML = '';
    document.getElementById('step-info').innerText =
        "✅ Grammar compiled! Enter a string and click 'Run' to test.";

    setTimeout(() => switchTab('tab-cfg'), 300);
}

// ===== DFS Path Finder =====
function findAcceptingPath(rMap, startSym, str) {
    let maxOps = 50000;
    let ops = 0;
    let foundPath = null;

    function dfs(idx, stack, currentPath, depth) {
        if (foundPath || ops > maxOps || depth > 200) return;
        ops++;

        if (idx === str.length && stack.length === 0) {
            foundPath = [...currentPath, {
                action: "Accept — stack empty, input consumed.",
                stack: [],
                inputIdx: idx
            }];
            return;
        }
        if (stack.length === 0) return;

        let top = stack[stack.length - 1];

        if (rMap[top]) {
            for (let rhs of rMap[top]) {
                let newStack = stack.slice(0, -1);
                for (let i = rhs.length - 1; i >= 0; i--) newStack.push(rhs[i]);
                let desc = `Pop [${top}] → Push [${rhs.length === 0 ? 'ε' : rhs.join(' ')}]`;
                dfs(idx, newStack,
                    [...currentPath, { action: desc, stack: [...newStack], inputIdx: idx }],
                    depth + 1);
                if (foundPath) return;
            }
        } else {
            if (idx < str.length && str[idx] === top) {
                let newStack = stack.slice(0, -1);
                let desc = `Match '${top}' → Pop [${top}]`;
                dfs(idx + 1, newStack,
                    [...currentPath, { action: desc, stack: [...newStack], inputIdx: idx + 1 }],
                    depth + 1);
                if (foundPath) return;
            }
        }
    }

    dfs(0, [startSym],
        [{ action: `Init: Push start symbol [${startSym}]`, stack: [startSym], inputIdx: 0 }],
        0);
    return foundPath;
}

// ===== Render Simulation State =====
function renderState() {
    if (simulationSteps.length === 0) return;
    let s = simulationSteps[currentStep];

    document.getElementById('step-info').innerHTML =
        `<span style="color:#93c5fd">Step ${currentStep + 1}/${simulationSteps.length}:</span> ${s.action}`;

    // Tape
    let tapeHtml = '';
    if (inputStr.length === 0) {
        tapeHtml = `<div class="tape-cell"><span style="color:var(--text-dim)">ε</span></div>`;
    } else {
        for (let i = 0; i < inputStr.length; i++) {
            let cls = "tape-cell";
            if (i < s.inputIdx) cls += " consumed";
            else if (i === s.inputIdx) cls += " active";
            tapeHtml += `<div class="${cls}">${inputStr[i]}</div>`;
        }
        if (s.inputIdx === inputStr.length) {
            tapeHtml += `<div class="tape-cell active"
        style="background:transparent;border:none;box-shadow:none;">🏁</div>`;
        }
    }
    document.getElementById('tape').innerHTML = tapeHtml;

    // Stack
    let stackHtml = '';
    for (let i = 0; i < s.stack.length; i++) {
        stackHtml += `<div class="stack-item">${s.stack[i]}</div>`;
    }
    if (s.stack.length === 0 && currentStep === simulationSteps.length - 1) {
        stackHtml = `<div style="color:var(--text-dim); margin:auto; font-style:italic;">(Empty)</div>`;
    }
    document.getElementById('stack').innerHTML = stackHtml;

    // Final verdict
    if (currentStep === simulationSteps.length - 1 && simulationSteps.length > 1) {
        let res = document.getElementById('result-status');
        res.className = "status accept";
        res.innerText = "ACCEPTED";
        res.style.display = "block";
        document.getElementById('btn-step').disabled = true;
        if (autoPlayInterval) toggleAutoPlay();
        document.getElementById('btn-auto').disabled = true;
    }
}

// ===== Controls =====
function step() {
    if (currentStep < simulationSteps.length - 1) {
        currentStep++;
        renderState();
    }
}

function toggleAutoPlay() {
    const btn = document.getElementById('btn-auto');
    if (autoPlayInterval) {
        clearInterval(autoPlayInterval);
        autoPlayInterval = null;
        btn.innerText = "Auto Run";
        btn.style.background = "";
    } else {
        if (currentStep >= simulationSteps.length - 1) return;
        btn.innerText = "Stop";
        btn.style.background = "var(--danger)";
        autoPlayInterval = setInterval(() => {
            if (currentStep < simulationSteps.length - 1) {
                step();
            } else {
                toggleAutoPlay();
            }
        }, 650);
    }
}

function resetSim() {
    if (autoPlayInterval) toggleAutoPlay();
    currentStep = 0;
    document.getElementById('result-status').style.display = "none";
    if (simulationSteps && simulationSteps.length > 1) {
        document.getElementById('btn-step').disabled = false;
        document.getElementById('btn-auto').disabled = false;
        document.getElementById('btn-auto').innerText = "Auto Run";
        document.getElementById('btn-auto').style.background = "";
    }
    renderState();
}

// ===== Helpers =====
function copyRules(r) {
    let copy = {};
    for (let k in r) copy[k] = r[k].map(arr => [...arr]);
    return copy;
}

// ===== Step 1: Epsilon Removal (structure-preserving) =====
function removeEpsilon(origRules, startSym) {
    let r = copyRules(origRules);

    // Find nullable symbols (fixpoint)
    let nullable = new Set();
    let changed = true;
    while (changed) {
        changed = false;
        for (let lhs in r) {
            if (nullable.has(lhs)) continue;
            for (let rhs of r[lhs]) {
                if (rhs.length === 0 || rhs.every(s => nullable.has(s))) {
                    nullable.add(lhs); changed = true; break;
                }
            }
        }
    }

    // Generate all combinations when nullable variables are omitted
    let noEps = {};
    for (let lhs in r) {
        noEps[lhs] = [];
        for (let rhs of r[lhs]) {
            if (rhs.length === 0) continue; // skip original ε productions
            let combs = [[]];
            for (let sym of rhs) {
                let temp = [];
                for (let c of combs) {
                    temp.push([...c, sym]); // always include the symbol
                    if (nullable.has(sym)) temp.push([...c]); // optionally omit if nullable
                }
                combs = temp;
            }
            for (let c of combs) {
                // Only add non-empty combinations (ε handled separately below)
                if (c.length > 0 &&
                    !noEps[lhs].some(x => JSON.stringify(x) === JSON.stringify(c))) {
                    noEps[lhs].push(c);
                }
            }
        }
    }

    // If start symbol was nullable, preserve S → ε
    if (nullable.has(startSym)) {
        if (!noEps[startSym]) noEps[startSym] = [];
        if (!noEps[startSym].some(x => x.length === 0)) {
            noEps[startSym].push([]);
        }
    }

    return noEps;
}

// ===== Step 2: Unit Production Removal =====
function removeUnitProductions(rules) {
    let r = copyRules(rules);
    // Build full NT set: anything that appears as a LHS OR looks like a non-terminal
    let ntSet = new Set(Object.keys(r));
    for (let lhs in r) {
        for (let rhs of r[lhs]) {
            for (let sym of rhs) {
                if (isNonTerminal(sym, ntSet)) ntSet.add(sym);
            }
        }
    }

    // Build unit production graph: edges from A to B if A → B is a unit production
    let unitGraph = {};
    for (let lhs in r) {
        unitGraph[lhs] = new Set();
        for (let rhs of r[lhs]) {
            if (rhs.length === 1 && ntSet.has(rhs[0])) {
                unitGraph[lhs].add(rhs[0]);
            }
        }
    }

    // Detect which NTs are in cycles in the unit graph
    // Using Tarjan's SCC algorithm (simplified: find SCCs of size > 1, or self-loops)
    let inCycle = new Set();
    for (let nt in unitGraph) {
        // Check if nt can reach itself through unit productions
        let visited = new Set();
        let queue = [...unitGraph[nt]]; // start from neighbors (not self)
        while (queue.length > 0) {
            let node = queue.shift();
            if (node === nt) { inCycle.add(nt); break; }
            if (visited.has(node)) continue;
            visited.add(node);
            if (unitGraph[node]) {
                for (let neighbor of unitGraph[node]) {
                    if (!visited.has(neighbor)) queue.push(neighbor);
                }
            }
        }
    }

    // If there are cyclic unit productions, handle them specially:
    // - Don't inline unit productions between NTs in the same cycle
    // - Only inline non-cyclic unit chains
    if (inCycle.size > 0) {
        let noUnit = {};
        for (let lhs in r) {
            noUnit[lhs] = [];
            for (let rhs of r[lhs]) {
                if (rhs.length === 1 && ntSet.has(rhs[0])) {
                    let target = rhs[0];
                    if (inCycle.has(lhs) && inCycle.has(target)) {
                        // Both in a cycle — keep the unit production as-is
                        // BUT substitute through non-cyclic chains below target
                        // For simplicity, just keep A → B if both are cyclic
                        if (!noUnit[lhs].some(x => JSON.stringify(x) === JSON.stringify(rhs))) {
                            noUnit[lhs].push(rhs);
                        }
                    } else if (!inCycle.has(target) && r[target]) {
                        // Target is not cyclic — inline its non-unit productions
                        let targetProds = getNonUnitProductions(r, target, ntSet, new Set());
                        for (let prod of targetProds) {
                            if (!noUnit[lhs].some(x => JSON.stringify(x) === JSON.stringify(prod))) {
                                noUnit[lhs].push(prod);
                            }
                        }
                    } else {
                        // Source not cyclic, target is — keep the unit production
                        if (!noUnit[lhs].some(x => JSON.stringify(x) === JSON.stringify(rhs))) {
                            noUnit[lhs].push(rhs);
                        }
                    }
                } else {
                    // Non-unit production — keep as-is
                    if (!noUnit[lhs].some(x => JSON.stringify(x) === JSON.stringify(rhs))) {
                        noUnit[lhs].push(rhs);
                    }
                }
            }
        }
        return noUnit;
    }

    // No cycles — standard transitive closure approach
    let unitPairs = new Set();
    ntSet.forEach(nt => unitPairs.add(`${nt},${nt}`));
    let changed = true;
    while (changed) {
        changed = false;
        for (let lhs in r) {
            for (let rhs of r[lhs]) {
                if (rhs.length === 1 && ntSet.has(rhs[0])) {
                    let B = rhs[0];
                    let toAdd = [];
                    unitPairs.forEach(pair => {
                        let p = pair.split(',');
                        if (p[1] === lhs && !unitPairs.has(`${p[0]},${B}`))
                            toAdd.push(`${p[0]},${B}`);
                    });
                    if (toAdd.length > 0) {
                        toAdd.forEach(x => unitPairs.add(x));
                        changed = true;
                    }
                }
            }
        }
    }

    // Replace unit productions with non-unit targets
    let noUnit = {};
    for (let lhs of Object.keys(r)) {
        noUnit[lhs] = [];
        unitPairs.forEach(pair => {
            let p = pair.split(',');
            if (p[0] === lhs) {
                let B = p[1];
                if (r[B]) {
                    for (let rhs of r[B]) {
                        if (rhs.length === 1 && ntSet.has(rhs[0])) continue;
                        if (!noUnit[lhs].some(x => JSON.stringify(x) === JSON.stringify(rhs))) {
                            noUnit[lhs].push(rhs);
                        }
                    }
                }
            }
        });
    }

    // Do NOT delete NTs with zero productions here.
    // Let removeUselessSymbols handle non-generating symbols properly.
    return noUnit;
}

// Helper: Get all non-unit productions reachable through unit chains from a given NT
function getNonUnitProductions(rules, nt, ntSet, visited) {
    if (visited.has(nt)) return [];
    visited.add(nt);
    let results = [];
    if (!rules[nt]) return results;
    for (let rhs of rules[nt]) {
        if (rhs.length === 1 && ntSet.has(rhs[0])) {
            // Follow unit chain
            results.push(...getNonUnitProductions(rules, rhs[0], ntSet, visited));
        } else {
            results.push(rhs);
        }
    }
    return results;
}

// ===== Step 3: Useless Symbol Elimination =====
function removeUselessSymbols(rMap, startSym) {
    let r = copyRules(rMap);

    // Build proper NT set using isNonTerminal()
    let ntSet = new Set(Object.keys(r));
    for (let lhs in r)
        for (let rhs of r[lhs])
            for (let s of rhs)
                if (isNonTerminal(s, ntSet)) ntSet.add(s);

    // Identify terminals: symbols in RHS that are NOT non-terminals
    let tSet = new Set();
    for (let lhs in r)
        for (let rhs of r[lhs])
            for (let s of rhs)
                if (!ntSet.has(s)) tSet.add(s);

    // --- Phase 1: Remove non-generating symbols ---
    // A symbol is generating if:
    //   - it is a terminal, OR
    //   - it is a NT with at least one production where every symbol is generating
    //     (including the empty production → always generating)
    let generating = new Set([...tSet]);
    let changed = true;
    while (changed) {
        changed = false;
        for (let lhs in r) {
            if (generating.has(lhs)) continue;
            for (let rhs of r[lhs]) {
                // Empty production (ε) → this NT is generating
                if (rhs.length === 0 || rhs.every(s => generating.has(s))) {
                    generating.add(lhs);
                    changed = true;
                    break;
                }
            }
        }
    }

    // Keep only generating NTs and filter out productions with non-generating symbols
    let genRules = {};
    for (let lhs in r) {
        if (!generating.has(lhs)) continue;
        let filtered = r[lhs].filter(rhs => rhs.every(s => generating.has(s)));
        if (filtered.length > 0) genRules[lhs] = filtered;
    }

    // If start symbol has no generating rules, grammar generates ∅
    if (!genRules[startSym]) return {};

    // --- Phase 2: Remove unreachable symbols (BFS from start) ---
    let reachable = new Set([startSym]);
    changed = true;
    while (changed) {
        changed = false;
        for (let lhs in genRules) {
            if (!reachable.has(lhs)) continue;
            for (let rhs of genRules[lhs]) {
                for (let s of rhs) {
                    if (ntSet.has(s) && genRules[s] && !reachable.has(s)) {
                        reachable.add(s);
                        changed = true;
                    }
                }
            }
        }
    }

    let finRules = {};
    for (let lhs in genRules) {
        if (!reachable.has(lhs)) continue;
        let filtered = genRules[lhs].filter(rhs =>
            rhs.every(s => !ntSet.has(s) || reachable.has(s))
        );
        if (filtered.length > 0) finRules[lhs] = filtered;
    }
    return finRules;
}

// ===== Step 4: Left Recursion Elimination (Direct only, no mutual recursion) =====
// Only eliminates direct left recursion (A → Aα | β) for NTs that are NOT
// involved in mutual recursion with other NTs. When multiple NTs reference
// each other cyclically (e.g., S→ASA, A→S), eliminating LR causes explosion.
function eliminateLeftRecursion(r) {
    let result = copyRules(r);
    let allNTs = new Set(Object.keys(result));

    // Build reference graph: which NTs does each NT reference in its productions?
    let refGraph = {};
    for (let nt of allNTs) {
        refGraph[nt] = new Set();
        if (!result[nt]) continue;
        for (let rhs of result[nt]) {
            for (let sym of rhs) {
                if (allNTs.has(sym) && sym !== nt) {
                    refGraph[nt].add(sym);
                }
            }
        }
    }

    // Detect NTs in mutual recursion (part of a cycle of size ≥ 2 in the ref graph)
    let mutuallyRecursive = new Set();
    for (let nt of allNTs) {
        // Check if any NT that 'nt' references can reach back to 'nt'
        for (let target of refGraph[nt]) {
            // BFS from 'target' to see if it can reach 'nt'
            let visited = new Set();
            let queue = [target];
            let found = false;
            while (queue.length > 0) {
                let node = queue.shift();
                if (node === nt) { found = true; break; }
                if (visited.has(node)) continue;
                visited.add(node);
                if (refGraph[node]) {
                    for (let neighbor of refGraph[node]) {
                        if (!visited.has(neighbor)) queue.push(neighbor);
                    }
                }
            }
            if (found) {
                mutuallyRecursive.add(nt);
                break;
            }
        }
    }

    let ntOrder = Object.keys(result);

    for (let i = 0; i < ntOrder.length; i++) {
        let Ai = ntOrder[i];
        if (!result[Ai]) continue;

        // Skip LR elimination for mutually recursive NTs
        if (mutuallyRecursive.has(Ai)) continue;

        // Check for and eliminate direct left recursion only
        let leftRec = [], nonLeftRec = [];
        for (let rhs of result[Ai]) {
            if (rhs.length > 0 && rhs[0] === Ai) leftRec.push(rhs.slice(1));
            else nonLeftRec.push(rhs);
        }

        if (leftRec.length > 0) {
            let newNt = Ai + "'";
            while (result[newNt]) newNt += "'";

            if (nonLeftRec.length === 0) {
                // Purely left-recursive with no base case → non-generating
                result[Ai] = [];
            } else {
                result[Ai] = nonLeftRec.map(beta =>
                    beta.length === 0 ? [newNt] : [...beta, newNt]
                );
                result[newNt] = [
                    ...leftRec.map(alpha => [...alpha, newNt]),
                    []   // ε production so new NT can terminate
                ];
                ntOrder.push(newNt);
            }
        }
    }

    return result;
}

// ===== Step 5: CFG Minimization =====
// FIX 1: Accept startSym parameter. When the start symbol is nullable,
//        removeEpsilon deliberately keeps S → ε. minimizeCFGRules must NOT
//        discard it — otherwise the PDA can never accept the empty string.
function minimizeCFGRules(r, startSym) {
    let minRules = {};
    for (let lhs in r) {
        let unique = [];
        let seen = new Set();
        for (let rhs of r[lhs]) {
            if (rhs.length === 1 && rhs[0] === lhs) continue; // remove A → A
            let key = JSON.stringify(rhs);
            if (!seen.has(key)) { seen.add(key); unique.push(rhs); }
        }
        // Always keep the start symbol even if its only surviving production is ε.
        // For all other NTs, only add them if they have at least one production.
        if (unique.length > 0 || lhs === startSym) {
            minRules[lhs] = unique;
        }
    }
    return minRules;
}

// ===== Render CFG =====
function renderCFG(rMap, elementId) {
    let html = '';
    for (let lhs in rMap) {
        let rhsList = rMap[lhs].map(rhs => rhs.length === 0 ? 'ε' : rhs.join(''));
        html += `<div><b>${lhs}</b> &rarr; ${rhsList.join(' | ')}</div>`;
    }
    if (html === '') html = '<div style="color:var(--danger)">No valid rules remaining.</div>';
    document.getElementById(elementId).innerHTML = html;
}

// ===== PDA State Diagram Renderer =====
function renderPDADiagram(minimizedRules, termsArr, startSym) {
    const svg = document.getElementById('pda-diagram');
    const ns = 'http://www.w3.org/2000/svg';
    svg.innerHTML = '';
    svg.setAttribute('viewBox', '0 0 960 400');

    const defs = document.createElementNS(ns, 'defs');

    const gBlue = document.createElementNS(ns, 'radialGradient');
    gBlue.setAttribute('id', 'grad-blue');
    gBlue.innerHTML = `<stop offset="0%" stop-color="#60a5fa"/><stop offset="100%" stop-color="#1d4ed8"/>`;
    defs.appendChild(gBlue);

    const gGreen = document.createElementNS(ns, 'radialGradient');
    gGreen.setAttribute('id', 'grad-green');
    gGreen.innerHTML = `<stop offset="0%" stop-color="#4ade80"/><stop offset="100%" stop-color="#15803d"/>`;
    defs.appendChild(gGreen);

    const glow = document.createElementNS(ns, 'filter');
    glow.setAttribute('id', 'glow');
    glow.setAttribute('x', '-50%'); glow.setAttribute('y', '-50%');
    glow.setAttribute('width', '200%'); glow.setAttribute('height', '200%');
    glow.innerHTML = `<feGaussianBlur stdDeviation="4" result="blur"/>
    <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>`;
    defs.appendChild(glow);

    const shadow = document.createElementNS(ns, 'filter');
    shadow.setAttribute('id', 'shadow');
    shadow.innerHTML = `<feDropShadow dx="0" dy="2" stdDeviation="3"
    flood-color="#000" flood-opacity="0.4"/>`;
    defs.appendChild(shadow);

    function makeMarker(id, color) {
        const m = document.createElementNS(ns, 'marker');
        m.setAttribute('id', id);
        m.setAttribute('viewBox', '0 0 12 8');
        m.setAttribute('refX', '11'); m.setAttribute('refY', '4');
        m.setAttribute('markerWidth', '10'); m.setAttribute('markerHeight', '7');
        m.setAttribute('orient', 'auto');
        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', 'M0,0 L12,4 L0,8 L3,4 Z');
        p.setAttribute('fill', color);
        m.appendChild(p);
        defs.appendChild(m);
    }
    makeMarker('arr-b', '#60a5fa');
    makeMarker('arr-g', '#4ade80');
    makeMarker('arr-m', '#94a3b8');

    svg.appendChild(defs);

    function el(tag, attrs) {
        const e = document.createElementNS(ns, tag);
        for (const k in attrs) e.setAttribute(k, attrs[k]);
        return e;
    }
    function addText(x, y, text, opts = {}) {
        const t = el('text', {
            x, y,
            'font-size': opts.size || 14,
            'fill': opts.color || '#e2e8f0',
            'text-anchor': opts.anchor || 'middle',
            'font-family': "'Segoe UI', system-ui, sans-serif",
            'font-weight': opts.weight || '400',
            'dominant-baseline': opts.baseline || 'auto'
        });
        t.textContent = text;
        svg.appendChild(t);
        return t;
    }
    function addPath(d, stroke, opts = {}) {
        svg.appendChild(el('path', {
            d, fill: opts.fill || 'none', stroke,
            'stroke-width': opts.sw || 2,
            'marker-end': opts.marker ? `url(#${opts.marker})` : '',
            'stroke-dasharray': opts.dash || '',
            'opacity': opts.opacity || '1'
        }));
    }

    const cy = 235;
    const stateData = [
        { label: 'q₀', sub: 'Start', x: 130, y: cy, r: 38, grad: 'url(#grad-blue)', glow: '#8b5cf6' },
        { label: 'q₁', sub: 'Loop', x: 480, y: cy, r: 44, grad: 'url(#grad-blue)', glow: '#8b5cf6' },
        { label: 'q₂', sub: 'Accept', x: 830, y: cy, r: 38, grad: 'url(#grad-green)', glow: '#22c55e', accept: true }
    ];

    // Background grid dots
    for (let gx = 30; gx < 940; gx += 40)
        for (let gy = 20; gy < 390; gy += 40)
            svg.appendChild(el('circle', { cx: gx, cy: gy, r: 0.6, fill: '#1e293b' }));

    // Start arrow
    addPath(`M 30 ${cy} L ${stateData[0].x - stateData[0].r - 4} ${cy}`,
        '#60a5fa', { sw: 2.5, marker: 'arr-b' });
    addText(55, cy - 14, 'start', { size: 11, color: '#64748b', weight: '500' });

    // q0 → q1
    const a1x = stateData[0].x + stateData[0].r + 4;
    const a1e = stateData[1].x - stateData[1].r - 4;
    const a1mid = (a1x + a1e) / 2;
    addPath(`M ${a1x} ${cy} Q ${a1mid} ${cy - 40} ${a1e} ${cy}`,
        '#60a5fa', { sw: 2.5, marker: 'arr-b' });
    const lbl1 = `ε, ε → ${startSym}$`;
    const pill1W = lbl1.length * 7.5 + 24;
    svg.appendChild(el('rect', {
        x: a1mid - pill1W / 2, y: cy - 68, width: pill1W, height: 24,
        rx: 12, fill: 'rgba(30,41,59,0.92)', stroke: '#8b5cf6', 'stroke-width': 1
    }));
    addText(a1mid, cy - 52, lbl1, { size: 12, color: '#93c5fd', weight: '600' });

    // q1 → q2
    const a2x = stateData[1].x + stateData[1].r + 4;
    const a2e = stateData[2].x - stateData[2].r - 4;
    const a2mid = (a2x + a2e) / 2;
    addPath(`M ${a2x} ${cy} Q ${a2mid} ${cy - 40} ${a2e} ${cy}`,
        '#4ade80', { sw: 2.5, marker: 'arr-g' });
    const lbl2 = 'ε, $ → ε';
    const pill2W = lbl2.length * 7.5 + 24;
    svg.appendChild(el('rect', {
        x: a2mid - pill2W / 2, y: cy - 68, width: pill2W, height: 24,
        rx: 12, fill: 'rgba(30,41,59,0.92)', stroke: '#22c55e', 'stroke-width': 1
    }));
    addText(a2mid, cy - 52, lbl2, { size: 12, color: '#86efac', weight: '600' });

    // Self-loop on q1
    const lx = stateData[1].x;
    const ly = stateData[1].y;
    const lr2 = stateData[1].r;
    const loopTopY = ly - lr2 - 2;
    addPath(
        `M ${lx - 26} ${loopTopY} C ${lx - 70} ${loopTopY - 90} ${lx + 70} ${loopTopY - 90} ${lx + 26} ${loopTopY}`,
        '#94a3b8', { sw: 2, marker: 'arr-m' }
    );

    // Collect transition labels
    let expandLabels = [];
    for (const lhs in minimizedRules) {
        for (const rhs of minimizedRules[lhs]) {
            const rhsStr = rhs.length === 0 ? 'ε' : rhs.join('');
            expandLabels.push(`ε, ${lhs} → ${rhsStr}`);
        }
    }
    let matchLabels = [];
    termsArr.forEach(a => matchLabels.push(`${a}, ${a} → ε`));

    const allLabels = [...expandLabels, ...matchLabels];
    const lineH = 17;
    const maxShow = 7;
    const shownLabels = allLabels.length <= maxShow
        ? allLabels
        : [...allLabels.slice(0, maxShow - 1), `… +${allLabels.length - maxShow + 1} more`];

    const boxH = shownLabels.length * lineH + 36;
    const boxW = 180;
    const boxX = lx - boxW / 2;

    // FIX 4: Clamp the label box so it never clips outside the SVG viewBox top.
    const boxY = Math.max(6, stateData[1].y - stateData[1].r - 95 - boxH);

    svg.appendChild(el('rect', {
        x: boxX, y: boxY, width: boxW, height: boxH,
        rx: 10, fill: 'rgba(15,23,42,0.88)', stroke: '#334155', 'stroke-width': 1
    }));
    svg.appendChild(el('line', {
        x1: boxX + 8, y1: boxY + 18, x2: boxX + boxW - 8, y2: boxY + 18,
        stroke: '#334155', 'stroke-width': 1
    }));
    addText(lx, boxY + 14, 'Self-loop transitions', { size: 10, color: '#64748b', weight: '600' });
    shownLabels.forEach((lbl, i) => {
        const isMore = lbl.startsWith('…');
        addText(lx, boxY + 34 + i * lineH, lbl, {
            size: 11,
            color: isMore ? '#64748b' : '#cbd5e1',
            weight: isMore ? '400' : '500'
        });
    });

    // Draw states (on top)
    stateData.forEach(s => {
        svg.appendChild(el('circle', {
            cx: s.x, cy: s.y, r: s.r + 8,
            fill: 'none', stroke: s.glow, 'stroke-width': 1.5, opacity: 0.2,
            filter: 'url(#glow)'
        }));
        svg.appendChild(el('circle', {
            cx: s.x, cy: s.y, r: s.r,
            fill: s.grad, stroke: 'rgba(255,255,255,0.15)', 'stroke-width': 2,
            filter: 'url(#shadow)'
        }));
        if (s.accept) {
            svg.appendChild(el('circle', {
                cx: s.x, cy: s.y, r: s.r - 7,
                fill: 'none', stroke: 'rgba(255,255,255,0.35)', 'stroke-width': 2
            }));
        }
        addText(s.x, s.y + 6, s.label, { size: 20, color: '#fff', weight: '700' });
        addText(s.x, s.y + s.r + 20, s.sub, { size: 11, color: '#94a3b8', weight: '500' });
    });
}

// ===== Quick Test (Page 4) =====
function quickTest() {
    const testStr = document.getElementById('quick-test-input').value.trim();
    const resultEl = document.getElementById('quick-test-result');

    if (!startSymbol || Object.keys(minimizedRules).length === 0) {
        resultEl.className = 'quick-test-result show';
        resultEl.innerHTML = `
      <div class="qt-card reject-bg">
        <div class="qt-badge reject"><span class="qt-badge-icon">⚠</span> No Grammar</div>
        <div class="qt-info">Please go back to Step 1 and compile a grammar first.</div>
      </div>`;
        return;
    }

    const path = findAcceptingPath(minimizedRules, startSymbol, testStr);
    const isAccepted = !!path;
    const cls = isAccepted ? 'accept' : 'reject';

    let tapeHtml = '';
    if (testStr.length === 0) {
        tapeHtml = '<span class="qt-tape-empty">ε (empty string)</span>';
    } else {
        testStr.split('').forEach(ch => {
            tapeHtml += `<div class="qt-tape-cell ${cls}-cell">${ch}</div>`;
        });
    }

    resultEl.className = 'quick-test-result show';
    resultEl.innerHTML = `
    <div class="qt-card ${cls}-bg">
      <div class="qt-badge ${cls}">
        <span class="qt-badge-icon">${isAccepted ? '✅' : '❌'}</span>
        ${isAccepted ? 'Accepted' : 'Rejected'}
      </div>
      <div class="qt-tape">${tapeHtml}</div>
      <div class="qt-info">
        ${isAccepted
            ? `The string belongs to the language <b>L(G)</b> generated by this grammar.`
            : `The string does <b>NOT</b> belong to the language <b>L(G)</b> generated by this grammar.`
        }
        ${isAccepted
            ? `<br><span class="qt-steps">Derivation: ${path.length} steps</span>`
            : ''
        }
      </div>
    </div>`;
}

// ===== Load & Simulate (Page 4) =====
function loadAndSimulate() {
    const simStr = document.getElementById('sim-string-input').value.trim();

    if (!startSymbol || Object.keys(minimizedRules).length === 0) {
        document.getElementById('step-info').innerHTML =
            "<span style='color:var(--danger)'>⚠ Please compile a grammar first on Step 1.</span>";
        return;
    }

    if (autoPlayInterval) { clearInterval(autoPlayInterval); autoPlayInterval = null; }

    inputStr = simStr;

    document.getElementById('step-info').innerText = "Computing execution path…";
    document.getElementById('btn-step').disabled = true;
    document.getElementById('btn-auto').disabled = true;
    document.getElementById('btn-auto').innerText = "Auto Run";
    document.getElementById('btn-auto').style.background = "";
    document.getElementById('result-status').style.display = "none";

    setTimeout(() => {
        let path = findAcceptingPath(minimizedRules, startSymbol, inputStr);

        if (!path) {
            simulationSteps = [{
                action: "No accepting path found.",
                stack: [startSymbol],
                inputIdx: 0
            }];
            document.getElementById('step-info').innerHTML =
                "<b>Result:</b> String is <span style='color:var(--danger)'>REJECTED</span> by the grammar.";
            let res = document.getElementById('result-status');
            res.className = "status reject";
            res.innerText = "REJECTED";
            res.style.display = "block";
        } else {
            simulationSteps = path;
            document.getElementById('step-info').innerText =
                "Path found! Step through the simulation below.";
            document.getElementById('btn-step').disabled = false;
            document.getElementById('btn-auto').disabled = false;
        }

        currentStep = 0;
        document.getElementById('btn-reset').disabled = false;
        renderState();
    }, 60);
}

// ===== Tab Navigation =====
function switchTab(tabId) {
    document.querySelectorAll('.tab-page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.tab-bar .tab').forEach(t => t.classList.remove('active'));
    const page = document.getElementById(tabId);
    if (page) page.classList.add('active');
    const btn = document.querySelector(`.tab-bar .tab[data-tab="${tabId}"]`);
    if (btn) btn.classList.add('active');
    updateProgress(tabId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ===== Init =====
window.onload = () => {
    document.getElementById('cfg-input').value = "";
    document.getElementById('sim-string-input').value = "";
    updateProgress('tab-input');
};
