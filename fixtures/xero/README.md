# Wattle Harbour Bookkeeping

These synthetic inputs use Xero's documented [Contacts](https://developer.xero.com/documentation/api/accounting/contacts), [Users](https://developer.xero.com/documentation/api/accounting/users), [Invoices](https://developer.xero.com/documentation/api/accounting/invoices) and [Attachments](https://developer.xero.com/documentation/api/accounting/attachments) response objects. The tenant and record IDs and all people and business details are invented. The files can be used offline. Attachment metadata uses the documented protected URL form and has no file bytes.

The two contact pages model overlap at a page boundary. They include archived contacts, a privacy-handling status, one valid Xero name longer than Blotter's limit, and one additional contact sharing the primary email on the same entity. Two separate entities also share a contact email. The users response has an existing principal, advisers and standard staff, a read-only user and an unverified staff member. The manifest represents the rehearsal's independent confirmation of current membership.

Invoices include deleted and voided history, a long multiline Unicode description, links and October dates on either side of Sydney's daylight-saving transition. They remain in the source archive. The import reports them and the attachment listings by ID.
