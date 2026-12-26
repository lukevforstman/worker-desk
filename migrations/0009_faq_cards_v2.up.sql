-- Migration 0009: Staging FAQ cards v2 (WO-4, D1/D3/D4 approved 2026-12-26).
-- Additive & reversible only — applied migrations 0001-0008 and the 'local' seed are untouched.
-- Changes:
--   1. Seeds approved English FAQ-WELCOME (version 1) with D1 automation disclosure and zero BSN keyword.
--   2. Publishes version 2 (setting version 1 is_current = false, preserving v1 in history) for all 34
--      seeded staging cards:
--        - Removes unsupported promises from FAQ-FIRST-DAY and FAQ-LOONHEFFINGSKORTING (EN/NL/PL/RO).
--        - Adds everyday English aliases ("when do we get paid", "how can i see my payslip").
--        - Sets staggered future review_by dates strictly before 2027-03-08 (2027-02-01..2027-03-06).
--        - Keeps synthetic = true on every staging card.

-- Step 1: Demote seeded v1 staging rows to history (is_current = false) unless an operator already
-- created a non-0009 higher version for that (environment, card_id, locale).
UPDATE faq_cards AS f1
SET is_current = false
WHERE f1.environment = 'staging'
  AND f1.version = 1
  AND f1.is_current = true
  AND f1.synthetic = true
  AND f1.updated_by IN ('seed:migration-0007-staging', 'seed:migration-0008-staging')
  AND NOT EXISTS (
      SELECT 1
      FROM faq_cards AS f2
      WHERE f2.environment = f1.environment
        AND f2.card_id = f1.card_id
        AND f2.locale = f1.locale
        AND f2.version >= 2
        AND f2.updated_by <> 'seed:migration-0009-staging'
  );

-- Step 2: Insert FAQ-WELCOME (v1) + all 34 v2 staging cards idempotently without clobbering
-- any existing current version (safe on repeated up runs and safe alongside operator edits).
INSERT INTO faq_cards (
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
SELECT
    v.environment, v.card_id, v.sup_id, v.intent, v.version, v.locale, v.status, v.text, v.aliases,
    v.policy_owner, v.approved_by, v.source_ref, v.effective_from::date, v.review_by::date, v.fallback_queue,
    v.synthetic, v.is_current, v.updated_by
FROM (
    VALUES
        -- 0. FAQ-WELCOME (D1 Appendix C + automation disclosure, English-only, zero BSN) — review_by 2027-02-01
        (
            'staging', 'FAQ-WELCOME', 'SUP-11', 'welcome', 1, 'en', 'approved',
            'Hello! This is an automated helper using approved information. I can answer questions about pay day, payslips, holiday allowance, tax discount, saved-up pay, your first day, and housing check-in. Write your question in one sentence. To reach a colleague, write: help.',
            ARRAY['hello', 'hi', 'hey', 'good morning', 'good afternoon', 'good evening'],
            'SYNTH-OWNER-OPS', 'luke',
            'wo-4:appendix-c (synthetic demo staging — NOT client policy)', '2026-12-26', '2027-02-01', 'intake',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 1. FAQ-PAY-DAY v2 (en/nl/pl/ro) — review_by 2027-02-05
        (
            'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 2, 'en', 'approved',
            'Most agencies pay every week or every four weeks, a few days after the work period ends. Your contract or the worker portal shows your exact pay day.',
            ARRAY['when do I get paid', 'when do we get paid', 'pay day', 'when is payday'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-05', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 2, 'nl', 'approved',
            'De meeste bureaus betalen elke week of elke vier weken, een paar dagen na afloop van de werkperiode. Je contract of het werknemersportaal laat je exacte betaaldag zien.',
            ARRAY['wanneer word ik betaald', 'betaaldag', 'wanneer is de betaaldag'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-05', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 2, 'pl', 'approved',
            'Większość agencji wypłaca wynagrodzenie co tydzień lub co cztery tygodnie, kilka dni po zakończeniu okresu pracy. Dokładny dzień wypłaty znajdziesz w umowie lub w portalu pracownika.',
            ARRAY['kiedy dostanę wypłatę', 'dzień wypłaty'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-05', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 2, 'ro', 'approved',
            'Majoritatea agențiilor plătesc săptămânal sau o dată la patru săptămâni, la câteva zile după încheierea perioadei de lucru. Ziua exactă a plății o găsești în contract sau în portalul angajatului.',
            ARRAY['când primesc salariul', 'ziua plății'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-05', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 2. FAQ-PAYSLIP-LOCATION v2 (en/lv/nl/pl/ro) — review_by 2027-02-10
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 2, 'en', 'approved',
            '[SYNTHETIC] You can find your payslips in the worker portal under ''Documents''. If you can''t log in, reply ''HELP'' and a colleague will contact you.',
            ARRAY['where can i get my payslip', 'where is my payslip', 'how can i see my payslip', 'payslip download'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic staging seed)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 2, 'lv', 'approved',
            '[SYNTHETIC] Algas lapiņas var atrast darbinieku portālā sadaļā ''Dokumenti''. Ja nevari pieslēgties, atbildi ''HELP'' un kolēģis sazināsies ar tevi.',
            ARRAY['algas lapiņa', 'kur atrast algas lapiņu'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic staging seed)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 2, 'nl', 'approved',
            'Je vindt je loonstroken in het werknemersportaal onder ''Documenten''. Als je niet kunt inloggen, antwoord ''HELP'' en een collega neemt contact met je op.',
            ARRAY['waar vind ik mijn loonstrook', 'loonstrook downloaden'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 2, 'pl', 'approved',
            'Swoje paski płac znajdziesz w portalu pracownika w sekcji ''Dokumenty''. Jeśli nie możesz się zalogować, odpowiedz ''HELP'', a kolega skontaktuje się z Tobą.',
            ARRAY['gdzie znajdę pasek płac', 'pobierz pasek płac'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 2, 'ro', 'approved',
            'Îți găsești fluturașii de salariu în portalul angajatului, la secțiunea ''Documente''. Dacă nu te poți autentifica, răspunde ''HELP'' și un coleg te va contacta.',
            ARRAY['unde îmi găsesc fluturașul de salariu', 'descarcă fluturașul'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-10', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 3. FAQ-VAKANTIEGELD v2 (en/nl/pl/ro) — review_by 2027-02-14
        (
            'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 2, 'en', 'approved',
            'Holiday allowance. In the Netherlands it is at least 8% of your gross wage. Some agencies pay it once a year, others add it to every payslip or save it up. Your payslip shows how your agency does it.',
            ARRAY['vakantiegeld', 'holiday allowance', 'holiday pay'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-14', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 2, 'nl', 'approved',
            'Vakantiegeld. In Nederland is het minimaal 8% van je brutoloon. Sommige bureaus betalen het één keer per jaar, andere voegen het toe aan elke loonstrook of sparen het op. Je loonstrook laat zien hoe jouw bureau het doet.',
            ARRAY['vakantiegeld', 'vakantie-uitkering'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-14', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 2, 'pl', 'approved',
            'Dodatek urlopowy. W Holandii wynosi co najmniej 8% wynagrodzenia brutto. Niektóre agencje wypłacają go raz w roku, inne dodają go do każdej wypłaty lub odkładają. Twoja wypłata pokazuje, jak robi to Twoja agencja.',
            ARRAY['dodatek urlopowy', 'vakantiegeld'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-14', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 2, 'ro', 'approved',
            'Indemnizația de concediu. În Țările de Jos este de cel puțin 8% din salariul brut. Unele agenții o plătesc o dată pe an, altele o adaugă la fiecare fluturaș de salariu sau o pun deoparte. Fluturașul tău arată cum procedează agenția ta.',
            ARRAY['indemnizație de concediu', 'vakantiegeld'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-14', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 4. FAQ-LOONHEFFINGSKORTING v2 (en/nl/pl/ro): unsupported promise replaced with "write: help." — review_by 2027-02-18
        (
            'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 2, 'en', 'approved',
            'A tax discount on your wage. You can only use it with one employer or benefit at a time. To ask a colleague, write: help.',
            ARRAY['loonheffingskorting', 'tax discount', 'wage tax credit'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-18', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 2, 'nl', 'approved',
            'Een korting op de belasting over je loon. Je kunt deze maar bij één werkgever of uitkering tegelijk gebruiken. Om een collega te vragen, schrijf: help.',
            ARRAY['loonheffingskorting', 'korting loonheffing'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-18', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 2, 'pl', 'approved',
            'Ulga podatkowa od wynagrodzenia. Można z niej korzystać tylko u jednego pracodawcy lub przy jednym świadczeniu jednocześnie. Aby zapytać kolegę, napisz: help.',
            ARRAY['ulga podatkowa', 'loonheffingskorting'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-18', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 2, 'ro', 'approved',
            'O reducere de impozit pe salariu. O poți folosi la un singur angajator sau pentru o singură prestație odată. Pentru a întreba un coleg, scrie: help.',
            ARRAY['reducere de impozit', 'loonheffingskorting'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-18', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 5. FAQ-RESERVERINGEN v2 (en/nl/pl/ro) — review_by 2027-02-22
        (
            'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 2, 'en', 'approved',
            'Money the agency saves up for you, for example holiday hours or holiday allowance. It''s paid out later according to your contract.',
            ARRAY['reserveringen', 'reservations', 'saved up money on payslip'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-22', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 2, 'nl', 'approved',
            'Geld dat het bureau voor je opspaart, bijvoorbeeld vakantie-uren of vakantiegeld. Het wordt later uitbetaald volgens je contract.',
            ARRAY['reserveringen', 'opgespaard geld loonstrook'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-22', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 2, 'pl', 'approved',
            'Pieniądze, które agencja odkłada dla Ciebie, na przykład godziny urlopowe lub dodatek urlopowy. Są wypłacane później, zgodnie z umową.',
            ARRAY['reserveringen', 'odłożone pieniądze'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-22', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 2, 'ro', 'approved',
            'Bani pe care agenția îi pune deoparte pentru tine, de exemplu ore de concediu sau indemnizație de concediu. Sunt plătiți mai târziu, conform contractului.',
            ARRAY['reserveringen', 'bani puși deoparte'],
            'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
            'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-22', 'payroll',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 6. FAQ-FIRST-DAY v2 (en/nl/pl/ro): unsupported confirmation promise removed — review_by 2027-02-26
        (
            'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 2, 'en', 'approved',
            'Usually: your ID, safety shoes if the job needs them, and comfortable work clothes. Your coordinator tells you what the client provides.',
            ARRAY['what to bring first day', 'first day checklist', 'what do I need first day'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-26', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 2, 'nl', 'approved',
            'Meestal: je ID, veiligheidsschoenen als de baan die nodig heeft, en comfortabele werkkleding. Je coördinator vertelt je wat de klant verstrekt.',
            ARRAY['wat meenemen eerste dag', 'eerste werkdag checklist'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-26', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 2, 'pl', 'approved',
            'Zazwyczaj: dowód tożsamości, buty ochronne, jeśli praca ich wymaga, oraz wygodne ubranie robocze. Koordynator powie Ci, co zapewnia klient.',
            ARRAY['co zabrać pierwszego dnia', 'pierwszy dzień pracy'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-26', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 2, 'ro', 'approved',
            'De obicei: actul de identitate, încălțăminte de protecție dacă jobul o cere și haine de lucru confortabile. Coordonatorul îți spune ce oferă clientul.',
            ARRAY['ce să aduc în prima zi', 'prima zi de lucru'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-02-26', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 7. FAQ-BSN v2 (en/nl/pl/ro): exact educational-warning texts preserved — review_by 2027-03-02
        (
            'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 2, 'en', 'approved',
            'Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.',
            ARRAY['what is BSN', 'how to get BSN', 'burgerservicenummer'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-02', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 2, 'nl', 'approved',
            'Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat.',
            ARRAY['wat is BSN', 'hoe krijg ik een BSN', 'burgerservicenummer'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-02', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 2, 'pl', 'approved',
            'BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie.',
            ARRAY['co to jest BSN', 'jak uzyskać BSN'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-02', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 2, 'ro', 'approved',
            'BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat.',
            ARRAY['ce este BSN', 'cum obțin BSN'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-02', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),

        -- 8. FAQ-HOUSING-CHECKIN v2 (en/nl/lv/pl/ro) — review_by 2027-03-06
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 2, 'en', 'approved',
            '[SYNTHETIC] Check-in timing for housing is listed in your arrival instructions. If you need help with arrival timing, reply ''HELP'' and operations will assist.',
            ARRAY['when can i get into the house', 'housing check in time', 'check-in time'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic staging seed)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 2, 'nl', 'approved',
            '[SYNTHETIC] De inchecktijd voor huisvesting staat in je aankomstinstructies. Heb je hulp nodig met je aankomsttijd, antwoord dan ''HELP'' en een collega neemt contact op.',
            ARRAY['wanneer kan ik de woning in', 'inchecktijd huisvesting'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic staging seed)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 2, 'lv', 'approved',
            'Laiks, kad varēsi iekļūt mājoklī, ir norādīts tavos ierašanās norādījumos. Ja nepieciešama palīdzība ar ierašanās laiku, atbildi ''HELP'', un operāciju komanda palīdzēs.',
            ARRAY['kad varu iekļūt mājoklī', 'ierašanās laiks'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 2, 'pl', 'approved',
            'Godzina zameldowania w mieszkaniu jest podana w Twoich instrukcjach przyjazdu. Jeśli potrzebujesz pomocy z godziną przyjazdu, odpowiedz ''HELP'', a dział operacyjny pomoże.',
            ARRAY['kiedy mogę wejść do mieszkania', 'godzina zameldowania'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0009-staging'
        ),
        (
            'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 2, 'ro', 'approved',
            'Ora check-in-ului pentru locuință este trecută în instrucțiunile tale de sosire. Dacă ai nevoie de ajutor cu ora sosirii, răspunde ''HELP'' și echipa de operațiuni te va ajuta.',
            ARRAY['când pot intra în locuință', 'ora check-in-ului'],
            'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
            'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-06', 'operations',
            true, true, 'seed:migration-0009-staging'
        )
) AS v(
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
WHERE NOT EXISTS (
    SELECT 1
    FROM faq_cards AS existing
    WHERE existing.environment = v.environment
      AND existing.card_id = v.card_id
      AND existing.locale = v.locale
      AND (existing.version = v.version OR existing.is_current = true)
)
ON CONFLICT DO NOTHING;
