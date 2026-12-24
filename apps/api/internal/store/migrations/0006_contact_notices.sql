-- The certificate notices that went to an organization's contact
-- (organizations.contact_email), apart from the ones of who administers its
-- space (certificate_notices, 0004): one of the two failing doesn't send the
-- other again. One row per certificate and threshold, written only after the
-- mail service took the message; never the address.
--
-- The contact is an address that nobody verified, so the rows also say when
-- that organization's contact was last told of a threshold in an environment:
-- certificate_id has no foreign key, and neither a new certificate nor
-- deleting the old one starts the count again. They go with the
-- organization.
CREATE TABLE certificate_contact_notices (
	certificate_id uuid NOT NULL,
	threshold text NOT NULL CHECK (threshold IN ('30d', '7d', '1d', 'expired')),
	organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
	environment text NOT NULL CHECK (environment IN ('test', 'prod')),
	sent_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (certificate_id, threshold)
);
CREATE INDEX certificate_contact_notices_organization
	ON certificate_contact_notices (organization_id, environment, sent_at);
