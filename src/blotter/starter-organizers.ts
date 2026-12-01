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
    financialDetails('household', 'Who is covered by this collection? Give names, mailing address, county, phone number, household size, and number age 65 or older.'),
    hasFinancialItems('has_accounts', 'Do you have bank, investment or retirement accounts, digital assets, or lines of credit?'),
    financialDetails('accounts', 'For each account or line, give the institution, account type, last four digits, and current balance or available credit in USD.',
      'Recent account or line-of-credit statements', ifYes('has_accounts')),
    hasFinancialItems('has_real_estate', 'Do you own any real estate, including a home or other property?'),
    financialDetails('real_estate', 'For each property, give the address, purchase date and price, current value, loan balance, and monthly payment in USD.',
      'Mortgage statements and property value support', ifYes('has_real_estate')),
    hasFinancialItems('has_other_assets', 'Do you own vehicles, have life insurance with cash value, or own any other valuable assets?'),
    financialDetails('other_assets', 'For each asset, give a description, current value, loan balance, and monthly payment in USD. Include year, make and model for vehicles.',
      'Asset valuations, loan statements, or insurance cash value records', ifYes('has_other_assets')),
    hasFinancialItems('has_credit_cards', 'Do you have any credit cards?'),
    financialDetails('credit_cards', 'For each card, give the issuer, credit limit, current balance, and minimum monthly payment in USD.',
      'Recent credit card statements', ifYes('has_credit_cards')),
    hasFinancialItems('has_business', 'Are you self-employed or do you have a business with receivables or card payments?'),
    financialDetails('business', 'List business names, monthly net income in USD, amounts owed to the business and due dates, and card processors. Omit full account numbers.',
      'Business income, receivables, and payment processor records', ifYes('has_business')),
    hasFinancialItems('has_wages', 'Do you or your spouse receive wages?'),
    financialDetails('wages', 'For each job, give the employer and address, pay frequency, gross pay, and amounts withheld for taxes and other deductions in USD.',
      'Recent pay stubs', ifYes('has_wages')),
    hasFinancialItems('has_non_wage_income', 'Does your household receive other income, such as pensions, benefits, support, or rent?'),
    financialDetails('non_wage_income', 'List each other source of household income, its payment frequency, and amount in USD.',
      'Records supporting other household income', ifYes('has_non_wage_income')),
    financialDetails('living_expenses', 'List monthly amounts in USD for food and household items, housing and utilities, transport, health care, taxes, child care, and other necessary expenses.',
      'Records supporting monthly living expenses'),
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
