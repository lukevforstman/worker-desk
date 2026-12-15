-- Migration 0008: Staging approved synthetic FAQ cards seed (30 new cards: 6 new intents x 4 locales + 6 locale extensions).
-- Additive only — applied migrations 0001-0007 and the 'local' seed are untouched.
-- Exact texts from Luke-approved worker-desk-faq-cards-draft-v1.md (2026-12-15).
-- Synthetic demo staging content only — NOT client policy.

INSERT INTO faq_cards (
    environment, card_id, sup_id, intent, version, locale, status, text, aliases,
    policy_owner, approved_by, source_ref, effective_from, review_by, fallback_queue,
    synthetic, is_current, updated_by
)
VALUES
    -- 1. FAQ-PAY-DAY (C-PAY-02, SUP-01) — en, nl, pl, ro
    (
        'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 1, 'en', 'approved',
        'Most agencies pay every week or every four weeks, a few days after the work period ends. Your contract or the worker portal shows your exact pay day.',
        ARRAY['when do I get paid', 'pay day', 'when is payday'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 1, 'nl', 'approved',
        'De meeste bureaus betalen elke week of elke vier weken, een paar dagen na afloop van de werkperiode. Je contract of het werknemersportaal laat je exacte betaaldag zien.',
        ARRAY['wanneer word ik betaald', 'betaaldag', 'wanneer is de betaaldag'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 1, 'pl', 'approved',
        'Większość agencji wypłaca wynagrodzenie co tydzień lub co cztery tygodnie, kilka dni po zakończeniu okresu pracy. Dokładny dzień wypłaty znajdziesz w umowie lub w portalu pracownika.',
        ARRAY['kiedy dostanę wypłatę', 'dzień wypłaty'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-PAY-DAY', 'SUP-01', 'pay_day', 1, 'ro', 'approved',
        'Majoritatea agențiilor plătesc săptămânal sau o dată la patru săptămâni, la câteva zile după încheierea perioadei de lucru. Ziua exactă a plății o găsești în contract sau în portalul angajatului.',
        ARRAY['când primesc salariul', 'ziua plății'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-02 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 2. FAQ-VAKANTIEGELD (C-PAY-04, SUP-03) — en, nl, pl, ro
    (
        'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 1, 'en', 'approved',
        'Holiday allowance. In the Netherlands it is at least 8% of your gross wage. Some agencies pay it once a year, others add it to every payslip or save it up. Your payslip shows how your agency does it.',
        ARRAY['vakantiegeld', 'holiday allowance', 'holiday pay'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 1, 'nl', 'approved',
        'Vakantiegeld. In Nederland is het minimaal 8% van je brutoloon. Sommige bureaus betalen het één keer per jaar, andere voegen het toe aan elke loonstrook of sparen het op. Je loonstrook laat zien hoe jouw bureau het doet.',
        ARRAY['vakantiegeld', 'vakantie-uitkering'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 1, 'pl', 'approved',
        'Dodatek urlopowy. W Holandii wynosi co najmniej 8% wynagrodzenia brutto. Niektóre agencje wypłacają go raz w roku, inne dodają go do każdej wypłaty lub odkładają. Twoja wypłata pokazuje, jak robi to Twoja agencja.',
        ARRAY['dodatek urlopowy', 'vakantiegeld'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-VAKANTIEGELD', 'SUP-03', 'vakantiegeld', 1, 'ro', 'approved',
        'Indemnizația de concediu. În Țările de Jos este de cel puțin 8% din salariul brut. Unele agenții o plătesc o dată pe an, altele o adaugă la fiecare fluturaș de salariu sau o pun deoparte. Fluturașul tău arată cum procedează agenția ta.',
        ARRAY['indemnizație de concediu', 'vakantiegeld'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-04 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 3. FAQ-LOONHEFFINGSKORTING (C-PAY-05, SUP-03) — en, nl, pl, ro
    (
        'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 1, 'en', 'approved',
        'A tax discount on your wage. You can only use it with one employer or benefit at a time. If you''re unsure whether it''s set correctly, I can ask a colleague to check.',
        ARRAY['loonheffingskorting', 'tax discount', 'wage tax credit'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 1, 'nl', 'approved',
        'Een korting op de belasting over je loon. Je kunt deze maar bij één werkgever of uitkering tegelijk gebruiken. Als je niet zeker weet of dit goed staat ingesteld, kan ik een collega vragen om dit te controleren.',
        ARRAY['loonheffingskorting', 'korting loonheffing'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 1, 'pl', 'approved',
        'Ulga podatkowa od wynagrodzenia. Można z niej korzystać tylko u jednego pracodawcy lub przy jednym świadczeniu jednocześnie. Jeśli nie masz pewności, czy jest ustawiona prawidłowo, mogę poprosić kolegę o sprawdzenie.',
        ARRAY['ulga podatkowa', 'loonheffingskorting'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-LOONHEFFINGSKORTING', 'SUP-03', 'loonheffingskorting', 1, 'ro', 'approved',
        'O reducere de impozit pe salariu. O poți folosi la un singur angajator sau pentru o singură prestație odată. Dacă nu ești sigur că este setată corect, pot ruga un coleg să verifice.',
        ARRAY['reducere de impozit', 'loonheffingskorting'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 4. FAQ-RESERVERINGEN (C-PAY-06, SUP-03) — en, nl, pl, ro
    (
        'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 1, 'en', 'approved',
        'Money the agency saves up for you, for example holiday hours or holiday allowance. It''s paid out later according to your contract.',
        ARRAY['reserveringen', 'reservations', 'saved up money on payslip'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 1, 'nl', 'approved',
        'Geld dat het bureau voor je opspaart, bijvoorbeeld vakantie-uren of vakantiegeld. Het wordt later uitbetaald volgens je contract.',
        ARRAY['reserveringen', 'opgespaard geld loonstrook'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 1, 'pl', 'approved',
        'Pieniądze, które agencja odkłada dla Ciebie, na przykład godziny urlopowe lub dodatek urlopowy. Są wypłacane później, zgodnie z umową.',
        ARRAY['reserveringen', 'odłożone pieniądze'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-RESERVERINGEN', 'SUP-03', 'reserveringen', 1, 'ro', 'approved',
        'Bani pe care agenția îi pune deoparte pentru tine, de exemplu ore de concediu sau indemnizație de concediu. Sunt plătiți mai târziu, conform contractului.',
        ARRAY['reserveringen', 'bani puși deoparte'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:15#C-PAY-06 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 5. FAQ-FIRST-DAY (C-WORK-01, SUP-06) — en, nl, pl, ro
    (
        'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 1, 'en', 'approved',
        'Usually: your ID, safety shoes if the job needs them, and comfortable work clothes. Your coordinator tells you what the client provides. Shall I ask them to confirm for your job?',
        ARRAY['what to bring first day', 'first day checklist', 'what do I need first day'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 1, 'nl', 'approved',
        'Meestal: je ID, veiligheidsschoenen als de baan die nodig heeft, en comfortabele werkkleding. Je coördinator vertelt je wat de klant verstrekt. Zal ik hen vragen dit te bevestigen voor jouw baan?',
        ARRAY['wat meenemen eerste dag', 'eerste werkdag checklist'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 1, 'pl', 'approved',
        'Zazwyczaj: dowód tożsamości, buty ochronne, jeśli praca ich wymaga, oraz wygodne ubranie robocze. Koordynator powie Ci, co zapewnia klient. Czy mam poprosić o potwierdzenie dla Twojej pracy?',
        ARRAY['co zabrać pierwszego dnia', 'pierwszy dzień pracy'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-FIRST-DAY', 'SUP-06', 'first_day_checklist', 1, 'ro', 'approved',
        'De obicei: actul de identitate, încălțăminte de protecție dacă jobul o cere și haine de lucru confortabile. Coordonatorul îți spune ce oferă clientul. Să îi rog să confirme pentru jobul tău?',
        ARRAY['ce să aduc în prima zi', 'prima zi de lucru'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-WORK-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 6. FAQ-BSN (C-REG-01, SUP-07) — en, nl, pl, ro
    (
        'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 1, 'en', 'approved',
        'Your BSN is your Dutch citizen service number. You get it when you register at the municipality (gemeente), or at an RNI desk for short stays. Your agency usually helps make the appointment. Never send your BSN in this chat.',
        ARRAY['what is BSN', 'how to get BSN', 'burgerservicenummer'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 1, 'nl', 'approved',
        'Je BSN is je burgerservicenummer. Je krijgt het wanneer je je inschrijft bij de gemeente, of bij een RNI-loket voor een kort verblijf. Je bureau helpt meestal met het maken van de afspraak. Stuur je BSN nooit in deze chat.',
        ARRAY['wat is BSN', 'hoe krijg ik een BSN', 'burgerservicenummer'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 1, 'pl', 'approved',
        'BSN to Twój holenderski numer identyfikacyjny obywatela. Otrzymasz go przy rejestracji w gminie (gemeente) lub w punkcie RNI w przypadku krótkich pobytów. Agencja zazwyczaj pomaga umówić wizytę. Nigdy nie wysyłaj swojego BSN na tym czacie.',
        ARRAY['co to jest BSN', 'jak uzyskać BSN'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-BSN', 'SUP-07', 'bsn_info', 1, 'ro', 'approved',
        'BSN este numărul tău olandez de identificare cetățenească. Îl primești când te înregistrezi la primărie (gemeente) sau la un ghișeu RNI pentru șederi scurte. Agenția te ajută de obicei să faci programarea. Nu trimite niciodată BSN-ul în acest chat.',
        ARRAY['ce este BSN', 'cum obțin BSN'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:15#C-REG-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 7. Locale extensions for FAQ-PAYSLIP-LOCATION (SUP-01) — nl, pl, ro (live: en, lv from migration 0007)
    (
        'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'nl', 'approved',
        'Je vindt je loonstroken in het werknemersportaal onder ''Documenten''. Als je niet kunt inloggen, antwoord ''HELP'' en een collega neemt contact met je op.',
        ARRAY['waar vind ik mijn loonstrook', 'loonstrook downloaden'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'pl', 'approved',
        'Swoje paski płac znajdziesz w portalu pracownika w sekcji ''Dokumenty''. Jeśli nie możesz się zalogować, odpowiedz ''HELP'', a kolega skontaktuje się z Tobą.',
        ARRAY['gdzie znajdę pasek płac', 'pobierz pasek płac'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-PAYSLIP-LOCATION', 'SUP-01', 'payslip_location', 1, 'ro', 'approved',
        'Îți găsești fluturașii de salariu în portalul angajatului, la secțiunea ''Documente''. Dacă nu te poți autentifica, răspunde ''HELP'' și un coleg te va contacta.',
        ARRAY['unde îmi găsesc fluturașul de salariu', 'descarcă fluturașul'],
        'SYNTH-OWNER-PAYROLL', 'SYNTH-OWNER-PAYROLL',
        'notion:03#SUP-01 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'payroll',
        true, true, 'seed:migration-0008-staging'
    ),

    -- 8. Locale extensions for FAQ-HOUSING-CHECKIN (SUP-05) — lv, pl, ro (live: en, nl from migration 0007)
    (
        'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 1, 'lv', 'approved',
        'Laiks, kad varēsi iekļūt mājoklī, ir norādīts tavos ierašanās norādījumos. Ja nepieciešama palīdzība ar ierašanās laiku, atbildi ''HELP'', un operāciju komanda palīdzēs.',
        ARRAY['kad varu iekļūt mājoklī', 'ierašanās laiks'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 1, 'pl', 'approved',
        'Godzina zameldowania w mieszkaniu jest podana w Twoich instrukcjach przyjazdu. Jeśli potrzebujesz pomocy z godziną przyjazdu, odpowiedz ''HELP'', a dział operacyjny pomoże.',
        ARRAY['kiedy mogę wejść do mieszkania', 'godzina zameldowania'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    ),
    (
        'staging', 'FAQ-HOUSING-CHECKIN', 'SUP-05', 'housing_checkin_time', 1, 'ro', 'approved',
        'Ora check-in-ului pentru locuință este trecută în instrucțiunile tale de sosire. Dacă ai nevoie de ajutor cu ora sosirii, răspunde ''HELP'' și echipa de operațiuni te va ajuta.',
        ARRAY['când pot intra în locuință', 'ora check-in-ului'],
        'SYNTH-OWNER-OPS', 'SYNTH-OWNER-OPS',
        'notion:03#SUP-05 (synthetic demo staging — NOT client policy)', '2026-12-08', '2027-03-08', 'operations',
        true, true, 'seed:migration-0008-staging'
    )
ON CONFLICT DO NOTHING;
