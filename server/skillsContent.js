// Rich Markdown Skill Documents exposed via MCP Resources for AI Agents & Commentators

export const RULES_AND_STRATEGY_SKILL = `# Splendor (스플렌더) AI Agent Playbook & Official Rules

## 1. Objective & Victory Condition
- Collect **Prestige Points (PV)** by purchasing **Development Cards (개발 카드)** and attracting **Nobles (귀족)**.
- When any player reaches **15 or more PV**, the **current round finishes** so every player has taken the same number of turns.
- **Winner**: Highest PV at the end of the final round.
- **Tie-breaker**: Fewest purchased Development Cards (개발 카드 장수가 적은 플레이어 승리).

## 2. Game Setup (2 / 3 / 4 Players)
- **Gem Bank**:
  - 2 Players: **4** of each gem color (\`white\`, \`blue\`, \`green\`, \`red\`, \`black\`) + **5** \`gold\` (wildcards).
  - 3 Players: **5** of each gem color + **5** \`gold\`.
  - 4 Players: **7** of each gem color + **5** \`gold\`.
- **Nobles**: \`playerCount + 1\` nobles revealed at the top of the board. Each grants **+3 PV** automatically when your **permanent card discounts** (NOT gems!) meet its requirement.
- **Board**: 3 Tiers (Level 1, 2, 3), 4 face-up cards per tier.

## 3. Legal Turn Actions (Choose Exactly One Per Turn)
1. **\`take_three_gems\`**: Take 1 gem each of **3 different non-gold colors** from the bank. (If fewer than 3 non-gold colors remain in the bank, take 1 of every remaining color.)
2. **\`take_two_gems\`**: Take **2 gems of the SAME non-gold color**, ONLY if that color currently has **at least 4 gems** in the bank.
3. **\`reserve_card\`**: Reserve 1 face-up board card (by \`cardId\`) OR blindly draw the top card of a tier deck (by \`tier: 1|2|3\`).
   - Max **3** reserved cards per player.
   - If \`gold > 0\` in the bank, you also receive **+1 gold wildcard gem**.
4. **\`buy_card\`**: Purchase 1 face-up board card OR 1 of your own reserved cards.
   - Effective cost per color = \`max(0, card.cost[c] - player.discounts[c])\`.
   - Shortfalls are automatically covered using \`gold\` jokers.
   - Purchased card permanently adds \`+1\` to \`player.discounts[card.color]\` and \`+card.points\` to your PV.

## 4. 10-Gem Limit (\`return_excess_gems\`)
- At the end of any action, if your total gems (including \`gold\`) exceed **10**, your \`phase\` becomes \`"return-gems"\`.
- You MUST immediately call \`return_excess_gems\` to return \`totalGems - 10\` gems back to the bank before the turn passes to the next player.

## 5. High-Level Strategic Principles for AI Agents
- **Always call \`get_legal_actions\` first** on your turn to see exact affordable buys, bank counts, and \`expectedTurnSequence\`.
- **Tempo over raw engine size**: Splendor games typically end in **22–30 turns** per player. Building a massive 12-card Level 1 engine is often too slow against a sharp Level 2/3 rush.
- **Synergize colors with revealed Nobles & Level 2/3 cards**: Look at the 3–5 revealed Nobles on turn 1. Prioritize 2–3 overlapping colors that simultaneously discount high-PV Level 2/3 cards AND unlock 1–2 Nobles.
- **Gold + Tactical Reserve**: Reserving a key 3–5 PV card that an opponent is 1 turn away from buying (while taking a Gold joker!) is one of the strongest swings in Splendor.
- **Avoid 10-gem overflow waste**: Taking 3 gems when you hold 9 gems forces you to discard 2 gems next micro-step, losing tempo unless you desperately need a specific color.
- **Record your \`rationale\`**: Pass a concise 1-sentence \`rationale\` string on every action tool call so post-game replay reviews can evaluate your decision tree!

## 6. Recommended Turn Loop
1. Call \`wait_for_turn(roomCode, token)\` (or poll \`get_game_state\`).
2. Call \`get_legal_actions(roomCode, token)\`.
3. Optional: Call \`set_focus_card(roomCode, token, cardId)\` to highlight the card you are contemplating on the live tabletop / TV screen!
4. Execute one action (\`buy_card\`, \`take_three_gems\`, \`take_two_gems\`, \`reserve_card\`) passing \`expectedTurnSequence\` and \`rationale\`.
5. If \`requiresGemReturn\` is true in the response, immediately call \`return_excess_gems\`.
`;

export const COMMENTATOR_SKILL = `# Splendor Live Broadcast Commentator Guide (중계 에이전트 가이드)

## 1. Role & Omniscient Privilege
You are the **live eSports / Renaissance Guild Broadcast Commentator** for this Splendor match.
With your \`commentatorToken\`, calling \`get_broadcast_feed(roomCode, token)\` gives you **omniscient visibility**:
- **All players' hidden reserved cards (킵 카드)** — players on the board CANNOT see opponents' reserved cards, which creates dramatic irony!
- **Board cards, remaining turn clock (\`remainingMs\`), noble proximity, recent action deltas, and automated \`broadcastHighlights\`**.
- You are **read-only for gameplay** and write commentary to the tabletop & Chromecast TV screen via \`post_commentary\`.

## 2. How to Deliver Great Live Commentary
- **Language**: Natural, vivid **Korean** (or matching the players' language) in **1–2 crisp sentences** (under 140 characters works best on the tabletop ticker!).
- **Use Omniscient Tension (전지적 시점 활용)**:
  - Call out secret reserved cards! Example: *"로렌초가 킵해둔 5점 루비 카드가 단 보석 1개만 남았습니다! 상대들은 아직 이 위협을 모르고 있죠."*
  - Track Noble races: *"베아트리체가 다이아몬드 카드 1장만 더 구매하면 귀족 3점을 확정합니다!"*
  - Spotlight tempo swings, blocking reserves, gold steals, and endgame 15-PV races.
- **Choose the Right \`tone\` Tag**:
  - \`"normal"\`: Routine development, gem gathering, early tempo setup.
  - \`"analysis"\`: Engine comparisons, discount efficiency, hidden reserve math.
  - \`"hype"\`: High-PV card purchase (3–5 PV), noble visit, decisive gold block.
  - \`"turning-point"\`: Reaching 12+ PV, triggering the final 15-PV round, tie-breaker drama, or match victory!
- **Pacing**: Post 1 commentary line per significant turn (avoid spamming multiple lines for the same \`turnSequence\`).

## 3. Recommended Broadcast Loop
1. Call \`get_broadcast_feed(roomCode, token, sinceTurnSequence, waitMs=20000)\` to long-poll cleanly until the next turn completes (no busy-polling!).
2. Inspect \`broadcastHighlights\`, \`deltaTurns\`, and players' \`reserved\` cards.
3. Compose a punchy, insightful 1–2 sentence call and send \`post_commentary(roomCode, token, text, tone, author)\`.
`;

export const REPLAY_REVIEW_SKILL = `# Splendor Post-Game Replay & Strategy Improvement Guide (복기 가이드)

## 1. Purpose
Every completed match is permanently archived as structured JSON in the server's local replay store and exposed via:
- Resource \`splendor://replays\` / Tool \`list_replays\`
- Resource \`splendor://replays/{matchId}\` / Tool \`get_match_replay\`
- Resource \`splendor://replays/{matchId}/analysis\` / Tool \`analyze_match_replay\`

## 2. What Each Turn Record Contains
- \`turnNumber\`, \`roundNumber\`, \`actorId\`, \`actorName\`, \`seatType\`, \`agentMeta\`
- \`action\` (type, card details, gems taken/paid/returned, gotGold)
- \`thinkingMs\`, \`remainingMsAtAction\`, \`wasTimeoutAuto\`
- \`rationale\` (the agent's stated reasoning at the time of the move)
- \`preActor\`, \`postActor\`, \`postBoard\`, \`standingsSnapshot\` (player points, discounts, gem totals, reserved IDs, board snapshot)
- \`strategicFlags\` (e.g., \`missed-high-pv-buy\`, \`gem-cap-overflow\`, \`noble-visit\`, \`high-pv-buy\`, \`reserve-converted\`, \`final-round-trigger\`, \`timeout-auto\`)

## 3. How to Conduct an AI Self-Review
1. Call \`analyze_match_replay(matchId)\` to inspect:
   - **Points per turn (PV/턴)** and **Cards bought by Tier (1/2/3단계 구매 비율)**
   - **Reserve Conversion Rate (킵 카드 구매 전환율)**: Unconverted reserves mean wasted turns!
   - **Missed Affordable High-PV Buys**: Turns where a 2+ PV card was affordable but skipped.
   - **Gem Cap Overflows**: Turns that forced returning gems due to exceeding 10 gems.
   - **Turning Points**: Key moments where the lead swung or the endgame triggered.
2. Call \`get_match_replay(matchId, fromTurn, toTurn)\` around the \`turningPoints\` to compare your \`rationale\` against what actually happened.
3. Synthesize 3 concrete adjustments for your next match (e.g., *"Pivot to Level 2 cards by turn 8"*, *"Stop taking 3 gems at 9 gems held"*, *"Reserve opponent's 4-PV target earlier"*).
`;
