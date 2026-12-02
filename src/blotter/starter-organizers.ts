// Authored starting organizers, for firm review and tailoring to the engagement.
import type { OrganizerDefinition, OrganizerQuestion } from './organizers-definition';

const financialDetails = (key: string, label: string, request = '', when: OrganizerQuestion['when'] = null): OrganizerQuestion =>
  ({ key, label, type: 'text', options: [], required: true, when, request, workflowQuestion: '' });

const hasFinancialItems = (key: string, label: string): OrganizerQuestion =>
  ({ key, label, type: 'choice', options: ['Yes', 'No'], required: true, when: null, request: '', workflowQuestion: '' });

const ifYes = (question: string) => ({ question, values: ['Yes'] });

export const form433FOrganizer: OrganizerDefinition = {
  name: 'Form 433-F financial organizer',
  kind: 'tax',
  collectionForm: '433-F',
  version: 1,
  questions: [
    financialDetails('household', 'Give taxpayer and spouse names and phone numbers, mailing address, county, any address change since the last return, and household counts under 65 and 65 or older.'),
    hasFinancialItems('has_accounts', 'Do you have bank, payment service, investment or retirement accounts, or lines of credit?'),
    financialDetails('accounts', 'For each account or line, give the institution and address, account type, last four digits, personal or business use, and balance, value or available credit in USD.',
      'Recent account or line-of-credit statements', ifYes('has_accounts')),
    hasFinancialItems('has_digital_assets', 'Do you own or have a financial interest in any digital assets?'),
    financialDetails('digital_assets', 'List each digital asset, wallet or exchange name, exchange email if applicable, storage type, quantity and USD value as of today. Share public information only.',
      'Digital asset balance and valuation records', ifYes('has_digital_assets')),
    hasFinancialItems('has_real_estate', 'Do you own any real estate, including a home or other property?'),
    financialDetails('real_estate', 'For each property, give its location and use, purchase year and price, refinance year and amount, current value, balance owed, equity and monthly payments in USD.',
      'Mortgage statements and property value support', ifYes('has_real_estate')),
    hasFinancialItems('has_other_assets', 'Do you own vehicles, life insurance with cash value, business equipment or other valuable assets?'),
    financialDetails('other_assets', 'Describe each asset, including vehicle year, make and model or insurer name. Give purchase year, final payment month and year, monthly payment, value, balance owed and equity in USD.',
      'Asset valuations, loan statements, or insurance cash value records', ifYes('has_other_assets')),
    hasFinancialItems('has_credit_cards', 'Do you have any credit cards?'),
    financialDetails('credit_cards', 'For each card, give the issuer, credit limit, current balance, and minimum monthly payment in USD.',
      'Recent credit card statements', ifYes('has_credit_cards')),
    hasFinancialItems('has_business', 'Are you or your spouse self-employed?'),
    financialDetails('business', 'For each business, give its name, type, EIN and employee count excluding the owner.', '', ifYes('has_business')),
    hasFinancialItems('has_business_receivables', 'Are you or your business owed receivables?'),
    financialDetails('business_receivables', 'List debtors, addresses, amounts owed and total receivables available now in USD. Include government grants and contracts.',
      'Current accounts receivable records', ifYes('has_business_receivables')),
    hasFinancialItems('has_merchant_accounts', 'Do you or your business accept merchant card payments or digital asset payments?'),
    financialDetails('merchant_accounts', 'For each merchant account, give the holder, card type or exchange, bank and address, and last four digits of the merchant account number.',
      'Current merchant account records', ifYes('has_merchant_accounts')),
    hasFinancialItems('has_wages', 'Do you or your spouse receive wages?'),
    financialDetails('wages', 'For each job, give the person employed, employer and address, length of employment, pay frequency, gross pay and federal, state and local taxes per pay period in USD.',
      'Recent pay stubs', ifYes('has_wages')),
    hasFinancialItems('has_non_wage_income', 'Does your household receive self-employment income, rent, interest, dividends, pensions, benefits, support or other non-wage income?'),
    financialDetails('non_wage_income', 'List each non-wage income source and its monthly amount in USD. Give self-employment and rental income after expenses or taxes.',
      'Non-wage income records, including current-year profit and loss for self-employment or rental income', ifYes('has_non_wage_income')),
    financialDetails('living_expenses', 'List actual monthly amounts in USD for food and personal care, transportation, housing and utilities, health insurance and out-of-pocket medical costs.',
      'Records supporting monthly living expenses'),
    financialDetails('other_living_expenses', 'List monthly USD amounts for dependent care, estimated tax, life insurance, retirement, union dues, state or local tax debt, student loans and court-ordered payments. Enter none if these do not apply.'),
  ],
};

export function starterOrganizer(name: string, version: number): OrganizerDefinition {
  const tax = /return|941|withholding|1099|w-2|unemployment|tax|corporation|partnership/i.test(name);
  return { name: name + ' organizer', kind: tax ? 'tax' : 'bookkeeping', version, questions: [
    { key:'changes',label:tax ? 'Have entity, household or reporting circumstances changed since the prior period?' : 'Have accounts, services or responsible contacts changed since the prior period?',type:'choice',options:['Yes','No'],required:true,when:null,request:'',workflowQuestion:'' },
    { key:'change_details',label:'Describe the changes that your accountant should review',type:'text',options:[],required:true,when:{question:'changes',values:['Yes']},request:'Records supporting the reported changes',workflowQuestion:'' },
    { key:'outstanding',label:'What information is still outstanding or needs discussion?',type:'text',options:[],required:false,when:null,request:'',workflowQuestion:'' },
  ] };
}
