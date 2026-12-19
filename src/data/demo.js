export const demoStudent = {
  name: 'Demo Student',
  level: 'Basic',
  course: 'Communication + English',
  accessTill: '31 Mar 2027',
  totalFee: 12000,
  paid: 7000,
  due: 5000,
  nextDueDate: '15 Jan 2027',
  feeStatus: 'Partially Paid',
}

export const demoPayments = [
  { date: '05 Nov 2026', amount: 5000, mode: 'UPI' },
  { date: '05 Dec 2026', amount: 2000, mode: 'Cash' },
]

export const lastWeekTopper = {
  name: 'Riya Verma',
  score: 19,
  total: 20,
  week: '6 Dec 2026',
}

export const demoLeaderboard = [
  { name: 'Riya Verma', score: 19, total: 20, time: '08:42' },
  { name: 'Aarav Sharma', score: 18, total: 20, time: '09:10' },
  { name: 'Neha Patel', score: 18, total: 20, time: '11:05' },
  { name: 'Kabir Singh', score: 16, total: 20, time: '10:30' },
  { name: 'Demo Student', score: 15, total: 20, time: '12:15' },
  { name: 'Ishita Jain', score: 14, total: 20, time: '09:55' },
  { name: 'Mohit Yadav', score: 12, total: 20, time: '13:20' },
]

export const demoQuiz = {
  title: 'Weekly Quiz #1',
  day: 'Every Sunday',
  time: '6:00 PM to 7:00 PM',
  questions: [
    {
      q: 'Choose the correct sentence.',
      options: ['She go to school daily.', 'She goes to school daily.', 'She going to school daily.', 'She gone to school daily.'],
      answer: 1,
    },
    {
      q: 'Fill in the blank: He is good ___ mathematics.',
      options: ['at', 'on', 'in', 'with'],
      answer: 0,
    },
    {
      q: 'Which word is a conjunction?',
      options: ['quickly', 'because', 'beautiful', 'table'],
      answer: 1,
    },
  ],
}