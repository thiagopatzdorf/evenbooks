-- Evenbooks schema. Amounts are integers in the smallest currency unit: debit > 0, credit < 0.
-- The rules of bookkeeping live HERE, not in the application: an unbalanced, edited or back-dated entry is refused by the
-- database itself, whoever is writing. Statements are separated by a blank line (triggers contain semicolons).

CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, currency TEXT NOT NULL, exp INTEGER NOT NULL,
  fy_month INTEGER NOT NULL DEFAULT 1 CHECK (fy_month BETWEEN 1 AND 12), locked TEXT NOT NULL DEFAULT '', next_invoice INTEGER NOT NULL DEFAULT 1001,
  demo INTEGER NOT NULL DEFAULT 0, closing INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS orgs_demo ON orgs (created) WHERE demo = 1;

CREATE TABLE IF NOT EXISTS keys (hash TEXT PRIMARY KEY, id TEXT NOT NULL, org TEXT NOT NULL REFERENCES orgs (id), role TEXT NOT NULL CHECK (role IN ('owner','writer','viewer')),
  name TEXT NOT NULL, created INTEGER NOT NULL) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS keys_org ON keys (org);

-- People who sign in with Google. A row starts as an invitation (email only) and is bound to the Google account id on the first
-- sign-in, so a recycled address does not inherit the books. One person has many companies; one company has many people.
CREATE TABLE IF NOT EXISTS people (org TEXT NOT NULL REFERENCES orgs (id), id TEXT NOT NULL, email TEXT NOT NULL, sub TEXT, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner','writer','viewer')), created INTEGER NOT NULL, PRIMARY KEY (org, id)) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS people_email ON people (org, email);

CREATE UNIQUE INDEX IF NOT EXISTS people_sub ON people (sub, org) WHERE sub IS NOT NULL;

CREATE INDEX IF NOT EXISTS people_invited ON people (email) WHERE sub IS NULL;

CREATE TABLE IF NOT EXISTS accounts (org TEXT NOT NULL REFERENCES orgs (id), code TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')), detail TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org, code)) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS accounts_name ON accounts (org, name);

CREATE TABLE IF NOT EXISTS contacts (org TEXT NOT NULL REFERENCES orgs (id), id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, email TEXT, address TEXT, tax_id TEXT,
  PRIMARY KEY (org, id)) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS contacts_name ON contacts (org, name);

CREATE TABLE IF NOT EXISTS taxes (org TEXT NOT NULL REFERENCES orgs (id), code TEXT NOT NULL, name TEXT NOT NULL, rate INTEGER NOT NULL CHECK (rate BETWEEN 0 AND 1000000),
  recoverable INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (org, code)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS entries (org TEXT NOT NULL REFERENCES orgs (id), id TEXT NOT NULL, no INTEGER NOT NULL, date TEXT NOT NULL, memo TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL, ref TEXT, reverses TEXT, by_key TEXT NOT NULL, created INTEGER NOT NULL, req TEXT, req_hash TEXT, PRIMARY KEY (org, id)) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS entries_no ON entries (org, no);

CREATE UNIQUE INDEX IF NOT EXISTS entries_reverses ON entries (org, reverses) WHERE reverses IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS entries_req ON entries (org, req) WHERE req IS NOT NULL;

CREATE INDEX IF NOT EXISTS entries_date ON entries (org, date, no);

CREATE TABLE IF NOT EXISTS lines (org TEXT NOT NULL, entry TEXT NOT NULL, n INTEGER NOT NULL, date TEXT NOT NULL, account TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0 AND typeof(amount) = 'integer'),
  contact TEXT, memo TEXT, PRIMARY KEY (org, entry, n),
  FOREIGN KEY (org, account) REFERENCES accounts (org, code), FOREIGN KEY (org, entry) REFERENCES entries (org, id) DEFERRABLE INITIALLY DEFERRED) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS lines_account ON lines (org, account, date, amount);

CREATE INDEX IF NOT EXISTS lines_date ON lines (org, date, account, amount);

-- One row per account per month, kept by a trigger: reports never re-read the whole history.
CREATE TABLE IF NOT EXISTS balances (org TEXT NOT NULL, account TEXT NOT NULL, month TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (org, account, month)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS docs (org TEXT NOT NULL REFERENCES orgs (id), id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('invoice','bill')), number TEXT NOT NULL, contact TEXT NOT NULL,
  date TEXT NOT NULL, due TEXT NOT NULL, subtotal INTEGER NOT NULL, tax INTEGER NOT NULL, total INTEGER NOT NULL CHECK (total > 0), paid INTEGER NOT NULL DEFAULT 0, void INTEGER NOT NULL DEFAULT 0,
  entry TEXT NOT NULL, memo TEXT NOT NULL DEFAULT '', PRIMARY KEY (org, id),
  CHECK (paid >= 0 AND paid <= total), CHECK (void = 0 OR paid = 0),
  FOREIGN KEY (org, contact) REFERENCES contacts (org, id), FOREIGN KEY (org, entry) REFERENCES entries (org, id)) WITHOUT ROWID;

CREATE UNIQUE INDEX IF NOT EXISTS docs_invoice_number ON docs (org, number) WHERE kind = 'invoice';

-- The same vendor cannot bill the same number twice: the classic duplicate payment.
CREATE UNIQUE INDEX IF NOT EXISTS docs_bill_number ON docs (org, contact, number) WHERE kind = 'bill' AND void = 0;

CREATE INDEX IF NOT EXISTS docs_date ON docs (org, kind, date, id);

CREATE INDEX IF NOT EXISTS docs_open ON docs (org, kind, total - paid) WHERE void = 0 AND paid < total;

CREATE TABLE IF NOT EXISTS doc_lines (org TEXT NOT NULL, doc TEXT NOT NULL, n INTEGER NOT NULL, description TEXT NOT NULL, account TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL,
  tax_code TEXT, net INTEGER NOT NULL, tax INTEGER NOT NULL, PRIMARY KEY (org, doc, n), FOREIGN KEY (org, doc) REFERENCES docs (org, id)) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS doc_lines_tax ON doc_lines (org, tax_code) WHERE tax_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS payments (org TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, entry TEXT NOT NULL, date TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), account TEXT NOT NULL, void INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org, id), FOREIGN KEY (org, doc) REFERENCES docs (org, id), FOREIGN KEY (org, entry) REFERENCES entries (org, id)) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS payments_doc ON payments (org, doc);

CREATE TABLE IF NOT EXISTS bank_lines (org TEXT NOT NULL, id TEXT NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0), description TEXT NOT NULL, payee TEXT NOT NULL,
  entry TEXT, ignored INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (org, id), FOREIGN KEY (org, account) REFERENCES accounts (org, code), FOREIGN KEY (org, entry) REFERENCES entries (org, id)) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS bank_todo ON bank_lines (org, account, date) WHERE entry IS NULL AND ignored = 0;

CREATE INDEX IF NOT EXISTS bank_date ON bank_lines (org, account, date);

CREATE UNIQUE INDEX IF NOT EXISTS bank_entry ON bank_lines (org, entry, account) WHERE entry IS NOT NULL;

-- What the owner chose last time for this payee. Written on every categorization; no model involved.
CREATE TABLE IF NOT EXISTS payees (org TEXT NOT NULL, payee TEXT NOT NULL, outflow INTEGER NOT NULL, account TEXT NOT NULL, contact TEXT, PRIMARY KEY (org, payee, outflow)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS reconciliations (org TEXT NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL, balance INTEGER NOT NULL, by_key TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (org, account, date)) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS usage (day INTEGER NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, who)) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS entry_check BEFORE INSERT ON entries BEGIN
  SELECT RAISE(ABORT, 'EB:locked') WHERE NEW.date <= (SELECT locked FROM orgs WHERE id = NEW.org);
  SELECT RAISE(ABORT, 'EB:two_lines') WHERE (SELECT COUNT(*) FROM lines WHERE org = NEW.org AND entry = NEW.id) < 2;
  SELECT RAISE(ABORT, 'EB:unbalanced') WHERE (SELECT SUM(amount) FROM lines WHERE org = NEW.org AND entry = NEW.id) <> 0;
  SELECT RAISE(ABORT, 'EB:line_date') WHERE EXISTS (SELECT 1 FROM lines WHERE org = NEW.org AND entry = NEW.id AND date <> NEW.date);
END;

CREATE TRIGGER IF NOT EXISTS entry_frozen BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT, 'EB:immutable'); END;

CREATE TRIGGER IF NOT EXISTS entry_keep BEFORE DELETE ON entries WHEN (SELECT closing FROM orgs WHERE id = OLD.org) = 0 BEGIN SELECT RAISE(ABORT, 'EB:immutable'); END;

CREATE TRIGGER IF NOT EXISTS line_late BEFORE INSERT ON lines WHEN EXISTS (SELECT 1 FROM entries WHERE org = NEW.org AND id = NEW.entry) BEGIN SELECT RAISE(ABORT, 'EB:immutable'); END;

CREATE TRIGGER IF NOT EXISTS line_frozen BEFORE UPDATE ON lines BEGIN SELECT RAISE(ABORT, 'EB:immutable'); END;

CREATE TRIGGER IF NOT EXISTS line_keep BEFORE DELETE ON lines WHEN (SELECT closing FROM orgs WHERE id = OLD.org) = 0 BEGIN SELECT RAISE(ABORT, 'EB:immutable'); END;

CREATE TRIGGER IF NOT EXISTS line_balance AFTER INSERT ON lines BEGIN
  INSERT INTO balances (org, account, month, amount) VALUES (NEW.org, NEW.account, substr(NEW.date, 1, 7), NEW.amount)
    ON CONFLICT (org, account, month) DO UPDATE SET amount = amount + excluded.amount;
END;

CREATE TRIGGER IF NOT EXISTS doc_void_once BEFORE UPDATE OF void ON docs WHEN OLD.void = 1 BEGIN SELECT RAISE(ABORT, 'EB:already_void'); END;

CREATE TRIGGER IF NOT EXISTS payment_void_once BEFORE UPDATE OF void ON payments WHEN OLD.void = 1 BEGIN SELECT RAISE(ABORT, 'EB:already_void'); END;

CREATE TRIGGER IF NOT EXISTS bank_once BEFORE UPDATE OF entry ON bank_lines WHEN OLD.entry IS NOT NULL AND NEW.entry IS NOT NULL BEGIN SELECT RAISE(ABORT, 'EB:already_matched'); END;
