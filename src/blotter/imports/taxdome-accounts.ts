// TaxDome Help Center: Export your TaxDome data → Export accounts.
export const TAXDOME_ACCOUNTS = 'taxdome-accounts';
export const TAXDOME_ACCOUNT_PREFIX = 'taxdome:account:';

export function taxDomeAccounts(headers: string[]) {
  if (!['id', 'Account Name', 'Account Type', 'State'].every(header => headers.includes(header))) return;
  const tags = headers.filter(header => /^Tag #[1-9]\d*$/i.test(header));
  const contacts = headers.filter(header => /^Linked contact #[1-9]\d*$/i.test(header));
  const used = ['id', 'Account Name', 'Account Type', ...tags, ...contacts];

  return {
    used,
    read(row: Record<string, string>) {
      const id = row.id.trim();
      const type = row['Account Type'].trim().toLowerCase();
      return {
        id,
        type,
        entity: {
          client_id: id ? TAXDOME_ACCOUNT_PREFIX + id : '',
          client_name: row['Account Name'].trim(),
          entity_type: type === 'company' || type === 'other' || !type ? 'business' : type,
        },
        tags: tags.map(header => row[header]),
        // The export lists relationship names without a stable contact ID.
        contacts: contacts.map(header => ({
          contact_id: `taxdome:linked-contact:${header.split('#')[1]}`,
          contact_name: row[header].trim(),
        })).filter(contact => contact.contact_name),
      };
    },
  };
}
