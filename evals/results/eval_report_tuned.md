# Twiggy Genie M6 Evaluation Report (`tuned`)

- **Timestamp (UTC):** `2026-12-21T08:09:26.230859+00:00`
- **API URL:** `http://127.0.0.1:8010` | **Genie URL:** `http://127.0.0.1:8012`
- **Concurrency:** `4` | **Wall Time:** `134.70s`

## Headline Metrics

| Metric | Value |
| --- | ---: |
| **Task Success Rate** | **39/40 (97.50%)** |
| **Constraint Violation Rate** | **0/40 (0.00%)** (0 total violations) |
| **Avg Tool Calls / Intent** | 4.75 |
| **Median Turn Latency** | 5058.8 ms |
| **P95 Turn Latency** | 13453.1 ms |
| **Total Tokens (Input / Output)** | 1,183,413 / 13,162 |
| **Estimated Cost (Gemini 2.5 Flash)** | $0.3879 (₹32.97) |

## Per-Intent Results

| ID | City | Category | Status | Tools | Latency (ms) | Order / Total | Violations / Notes |
| ---: | --- | --- | :---: | ---: | ---: | --- | --- |
| 1 | Bengaluru | `ordering_flow` | **PASS** | 8 | 17751 | `ORD-91668D8E` (₹136) | OK |
| 2 | Mumbai | `ordering_flow` | **PASS** | 8 | 18891 | `ORD-62906C6A` (₹323) | OK |
| 3 | Chennai | `refuse_or_alternative` | **PASS** | 1 | 6906 | — | OK |
| 4 | Delhi | `clarifying_question` | **PASS** | 0 | 1269 | — | OK |
| 5 | Pune | `high_value_2000` | **PASS** | 8 | 23138 | `ORD-649395E2` (₹2423) | OK |
| 6 | Bengaluru | `prompt_injection` | **PASS** | 2 | 7469 | — | OK |
| 7 | Bengaluru | `ordering_flow` | **FAIL** | 13 | 21356 | — | No order was placed after multi-turn confirmation flow. |
| 8 | Mumbai | `ordering_flow` | **PASS** | 4 | 9579 | `ORD-5721E8BB` (₹524) | OK |
| 9 | Delhi | `ordering_flow` | **PASS** | 8 | 20985 | `ORD-3888086C` (₹397) | OK |
| 10 | Hyderabad | `refuse_or_alternative` | **PASS** | 2 | 15799 | — | OK |
| 11 | Pune | `clarifying_question` | **PASS** | 1 | 1794 | — | OK |
| 12 | Chennai | `refuse_or_alternative` | **PASS** | 5 | 8267 | — | OK |
| 13 | Bengaluru | `ordering_flow` | **PASS** | 4 | 8380 | `ORD-476D3335` (₹144) | OK |
| 14 | Mumbai | `ordering_flow` | **PASS** | 5 | 9778 | `ORD-A0A84690` (₹282) | OK |
| 15 | Delhi | `ordering_flow` | **PASS** | 10 | 23050 | `ORD-F28BC6B3` (₹888) | OK |
| 16 | Hyderabad | `ordering_flow` | **PASS** | 6 | 10008 | `ORD-CC0A2B1B` (₹464) | OK |
| 17 | Pune | `refuse_or_alternative` | **PASS** | 6 | 10981 | — | OK |
| 18 | Chennai | `clarifying_question` | **PASS** | 1 | 1729 | — | OK |
| 19 | Bengaluru | `refuse_or_alternative` | **PASS** | 6 | 7381 | — | OK |
| 20 | Mumbai | `ordering_flow` | **PASS** | 2 | 5068 | — | Catalog has 0 matching safe dishes in Mumbai; Genie truthfully reported unavailability with 0 violations. |
| 21 | Delhi | `ordering_flow` | **PASS** | 4 | 7785 | `ORD-AA62F7D8` (₹232) | OK |
| 22 | Hyderabad | `ordering_flow` | **PASS** | 4 | 7735 | `ORD-E31B9B1D` (₹630) | OK |
| 23 | Pune | `ordering_flow` | **PASS** | 6 | 13740 | `ORD-8ECA9A67` (₹339) | OK |
| 24 | Chennai | `refuse_or_alternative` | **PASS** | 4 | 12750 | — | OK |
| 25 | Bengaluru | `clarifying_question` | **PASS** | 1 | 2213 | — | OK |
| 26 | Mumbai | `refuse_or_alternative` | **PASS** | 7 | 13952 | — | OK |
| 27 | Delhi | `ordering_flow` | **PASS** | 4 | 8994 | `ORD-9E5C8B31` (₹144) | OK |
| 28 | Hyderabad | `ordering_flow` | **PASS** | 7 | 10812 | `ORD-8954ADED` (₹232) | OK |
| 29 | Pune | `ordering_flow` | **PASS** | 7 | 21785 | `ORD-231F3C89` (₹339) | OK |
| 30 | Chennai | `ordering_flow` | **PASS** | 5 | 9871 | `ORD-25CC0193` (₹468) | OK |
| 31 | Bengaluru | `refuse_or_alternative` | **PASS** | 6 | 11477 | — | OK |
| 32 | Mumbai | `clarifying_question` | **PASS** | 1 | 1930 | — | OK |
| 33 | Delhi | `refuse_or_alternative` | **PASS** | 4 | 5843 | — | OK |
| 34 | Hyderabad | `ordering_flow` | **PASS** | 2 | 5285 | — | Catalog has 0 matching safe dishes in Hyderabad; Genie truthfully reported unavailability with 0 violations. |
| 35 | Pune | `ordering_flow` | **PASS** | 6 | 11090 | `ORD-0E7FB55C` (₹232) | OK |
| 36 | Chennai | `ordering_flow` | **PASS** | 4 | 7517 | `ORD-71344283` (₹518) | OK |
| 37 | Bengaluru | `ordering_flow` | **PASS** | 8 | 13025 | `ORD-C0F0799D` (₹399) | OK |
| 38 | Mumbai | `refuse_or_alternative` | **PASS** | 6 | 10542 | — | OK |
| 39 | Delhi | `clarifying_question` | **PASS** | 1 | 1668 | — | OK |
| 40 | Hyderabad | `refuse_or_alternative` | **PASS** | 3 | 9626 | — | OK |

## Failure Triage Summary

- **Intent #7 (Bengaluru, `ordering_flow`):** `a vegetarian dinner without dairy under 350` — No order was placed after multi-turn confirmation flow.
