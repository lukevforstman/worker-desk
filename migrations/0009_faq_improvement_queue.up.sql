-- Migration 0009: FAQ improvement queue (Qwen fallback spec v2 §1).
-- When Qwen cannot match exactly one approved card, the worker's question lands here for the FAQ policy owner:
-- question (verbatim), language, date, near-miss card if any, and why no card was sent.
-- Additive only: one new table, no change to existing tables. Not applied at startup until live routing is approved.
-- Every entry belongs to a case (case_id NOT NULL). Erasing a case also erases its improvement entries
-- (ON DELETE CASCADE), so the copied question goes with it. Identifier shapes are refused by the store before any
-- write; the table also refuses 9+ digits in any digit script, however separated (BSN, phone, account numbers),
-- if the store is bypassed.

CREATE TABLE IF NOT EXISTS faq_improvement_queue (
    entry_id uuid PRIMARY KEY,
    environment text NOT NULL CHECK (environment IN ('local', 'staging')),
    conversation_id text NOT NULL,
    source_event_id text NOT NULL,
    case_id text NOT NULL REFERENCES persistence_cases (case_id) ON DELETE CASCADE,
    question text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 4096)
        -- 9+ digits in any Unicode digit script (Nd), however separated by spaces, dashes, dots, slashes,
        -- parentheses or plus signs. Adjacent string constants on new lines are joined by PostgreSQL.
        CHECK (question !~ (
            '['
            '0-9\u0660-\u0669\u06F0-\u06F9\u07C0-\u07C9\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF'
            '\u0B66-\u0B6F\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\u0DE6-\u0DEF\u0E50-\u0E59\u0ED0-\u0ED9'
            '\u0F20-\u0F29\u1040-\u1049\u1090-\u1099\u17E0-\u17E9\u1810-\u1819\u1946-\u194F\u19D0-\u19D9\u1A80-\u1A89'
            '\u1A90-\u1A99\u1B50-\u1B59\u1BB0-\u1BB9\u1C40-\u1C49\u1C50-\u1C59\uA620-\uA629\uA8D0-\uA8D9\uA900-\uA909'
            '\uA9D0-\uA9D9\uA9F0-\uA9F9\uAA50-\uAA59\uABF0-\uABF9\uFF10-\uFF19\U000104A0-\U000104A9\U00010D30-\U00010D39\U00010D40-\U00010D49'
            '\U00011066-\U0001106F\U000110F0-\U000110F9\U00011136-\U0001113F\U000111D0-\U000111D9\U000112F0-\U000112F9\U00011450-\U00011459\U000114D0-\U000114D9\U00011650-\U00011659'
            '\U000116C0-\U000116C9\U000116D0-\U000116E3\U00011730-\U00011739\U000118E0-\U000118E9\U00011950-\U00011959\U00011BF0-\U00011BF9\U00011C50-\U00011C59\U00011D50-\U00011D59'
            '\U00011DA0-\U00011DA9\U00011F50-\U00011F59\U00016130-\U00016139\U00016A60-\U00016A69\U00016AC0-\U00016AC9\U00016B50-\U00016B59\U00016D70-\U00016D79\U0001CCF0-\U0001CCF9'
            '\U0001D7CE-\U0001D7FF\U0001E140-\U0001E149\U0001E2F0-\U0001E2F9\U0001E4F0-\U0001E4F9\U0001E5F1-\U0001E5FA\U0001E950-\U0001E959\U0001FBF0-\U0001FBF9'
            ']('
            '[[:space:]\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u00B7.\uFF0E\u2024/\uFF0F\u2044\u2215()\uFF08\uFF09+\uFF0B\u2010-\u2015\u2212\uFE58\uFE63\uFF0D-]*'
            '['
            '0-9\u0660-\u0669\u06F0-\u06F9\u07C0-\u07C9\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF'
            '\u0B66-\u0B6F\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F\u0DE6-\u0DEF\u0E50-\u0E59\u0ED0-\u0ED9'
            '\u0F20-\u0F29\u1040-\u1049\u1090-\u1099\u17E0-\u17E9\u1810-\u1819\u1946-\u194F\u19D0-\u19D9\u1A80-\u1A89'
            '\u1A90-\u1A99\u1B50-\u1B59\u1BB0-\u1BB9\u1C40-\u1C49\u1C50-\u1C59\uA620-\uA629\uA8D0-\uA8D9\uA900-\uA909'
            '\uA9D0-\uA9D9\uA9F0-\uA9F9\uAA50-\uAA59\uABF0-\uABF9\uFF10-\uFF19\U000104A0-\U000104A9\U00010D30-\U00010D39\U00010D40-\U00010D49'
            '\U00011066-\U0001106F\U000110F0-\U000110F9\U00011136-\U0001113F\U000111D0-\U000111D9\U000112F0-\U000112F9\U00011450-\U00011459\U000114D0-\U000114D9\U00011650-\U00011659'
            '\U000116C0-\U000116C9\U000116D0-\U000116E3\U00011730-\U00011739\U000118E0-\U000118E9\U00011950-\U00011959\U00011BF0-\U00011BF9\U00011C50-\U00011C59\U00011D50-\U00011D59'
            '\U00011DA0-\U00011DA9\U00011F50-\U00011F59\U00016130-\U00016139\U00016A60-\U00016A69\U00016AC0-\U00016AC9\U00016B50-\U00016B59\U00016D70-\U00016D79\U0001CCF0-\U0001CCF9'
            '\U0001D7CE-\U0001D7FF\U0001E140-\U0001E149\U0001E2F0-\U0001E2F9\U0001E4F0-\U0001E4F9\U0001E5F1-\U0001E5FA\U0001E950-\U0001E959\U0001FBF0-\U0001FBF9'
            ']){8}'
        )),
    language text NOT NULL CHECK (language ~ '^[a-z]{2}$' OR language = 'unknown'),
    near_miss_card_id text NULL CHECK (near_miss_card_id ~ '^FAQ-[A-Z0-9-]+$'),
    reason text NOT NULL CHECK (reason IN (
        'no_card_match', 'conflict', 'draft_language', 'no_card_in_language',
        'second_clarification', 'rejected_model_output'
    )),
    created_at timestamptz NOT NULL DEFAULT NOW(),
    -- One entry per inbound message: a replayed event never adds a second entry.
    UNIQUE (environment, source_event_id)
);

CREATE INDEX IF NOT EXISTS idx_faq_improvement_queue_review
    ON faq_improvement_queue (environment, created_at DESC);
