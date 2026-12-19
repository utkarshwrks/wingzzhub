export const courses = [
  {
    id: 'spoken-english',
    path: '/spoken-english',
    title: 'Spoken English',
    icon: '🗣️',
    description: 'Build strong grammar and speak English with confidence.',
    topics: [
      { slug: 'tenses', title: 'Tenses', icon: '⏳', description: 'Present, past and future tenses with rules and examples.' },
      { slug: 'prepositions', title: 'Prepositions', icon: '📍', description: 'Prepositions of time, place and direction.' },
      { slug: 'pronouns', title: 'Pronouns', icon: '👤', description: 'Types of pronouns and how to use them correctly.' },
      { slug: 'conjunctions', title: 'Conjunctions', icon: '🔗', description: 'Join words and sentences smoothly.' },
      { slug: 'modals', title: 'Modals', icon: '🔑', description: 'Can, could, may, might, must, should and more.' },
    ],
  },
  {
    id: 'communication',
    path: '/communication',
    title: 'Communication',
    icon: '🎤',
    description: 'Speak with confidence: extempore, GD, notes and tips.',
    topics: [
      { slug: 'extempore', title: 'Extempore', icon: '🗣️', description: 'Topics and structure for speaking on the spot.' },
      { slug: 'gd-topics', title: 'GD Topics', icon: '💬', description: 'Latest and evergreen group discussion topics.' },
      { slug: 'gd-bank', title: 'GD Knowledge Bank', icon: '🏦', description: 'Facts, data and points to strengthen your GD.' },
      { slug: 'guidelines', title: 'Notes & Guidelines', icon: '📝', description: 'Notes and guidelines for better communication.' },
      { slug: 'tips', title: 'Tips', icon: '💡', description: 'Quick tips to improve speaking and confidence.' },
    ],
  },
  {
    id: 'verbal-ability',
    path: '/verbal-ability',
    title: 'Verbal Ability',
    icon: '🔤',
    description: 'Build vocabulary and crack verbal ability questions.',
    topics: [
      { slug: 'vocab', title: 'Vocab', icon: '📖', description: 'Words, meanings, synonyms and antonyms.' },
      { slug: 'para-jumbles', title: 'Para Jumbles', icon: '🧩', description: 'Arrange sentences in the correct order.' },
      { slug: 'para-summary', title: 'Para Summary', icon: '✍️', description: 'Pick the best summary of a paragraph.' },
      { slug: 'reading-comprehension', title: 'Reading Comprehension', icon: '📚', description: 'Passages with questions to practise.' },
      { slug: 'idioms', title: 'Idioms & Phrases', icon: '💭', description: 'Common idioms and phrases with meanings.' },
      { slug: 'spotting-errors', title: 'Spotting Errors', icon: '🔍', description: 'Find the error in the sentence.' },
    ],
  },
  {
    id: 'campus-placement',
    path: '/campus-placement',
    title: 'Campus Placement',
    icon: '💼',
    description: 'Interview preparation, resume and LinkedIn for placements.',
    topics: [
      { slug: 'questions', title: 'Interview Questions', icon: '❓', description: 'Commonly asked interview questions.' },
      { slug: 'preparation', title: 'Interview Preparation', icon: '🎯', description: 'How to prepare before the interview.' },
      { slug: 'hr', title: 'HR Round', icon: '🤝', description: 'HR questions and how to answer them.' },
      { slug: 'mr', title: 'MR Round', icon: '👔', description: 'Managerial round questions and tips.' },
      { slug: 'technical', title: 'Technical Round', icon: '⚙️', description: 'Technical round questions and topics.' },
      { slug: 'resume', title: 'Resume Preparation', icon: '📄', description: 'Build a strong resume step by step.' },
      { slug: 'linkedin', title: 'LinkedIn Building', icon: '🔗', description: 'Create a LinkedIn profile that recruiters notice.' },
    ],
  },
  {
    id: 'ielts-preparation',
    path: '/ielts-preparation',
    title: 'IELTS Preparation',
    icon: '🌍',
    description: 'Prepare for all four IELTS modules with practice and strategies.',
    topics: [
      { slug: 'listening', title: 'Listening', icon: '🎧', description: 'Listening practice, question types and tips.' },
      { slug: 'reading', title: 'Reading', icon: '📖', description: 'Reading passages and question strategies.' },
      { slug: 'writing-task-1', title: 'Writing Task 1', icon: '📊', description: 'Describe graphs, charts, maps and processes.' },
      { slug: 'writing-task-2', title: 'Writing Task 2', icon: '✍️', description: 'Essay structures, topics and sample answers.' },
      { slug: 'speaking', title: 'Speaking', icon: '🎤', description: 'Speaking parts 1, 2 and 3 with sample questions.' },
      { slug: 'vocabulary', title: 'IELTS Vocabulary', icon: '🔤', description: 'Topic-wise vocabulary and useful phrases.' },
      { slug: 'strategies', title: 'Strategies & Tips', icon: '💡', description: 'Time management and band score tips.' },
    ],
  },
]

export const allTopics = courses.flatMap((course) =>
  course.topics.map((topic) => ({
    ...topic,
    path: `${course.path}/${topic.slug}`,
    courseId: course.id,
    courseTitle: course.title,
    coursePath: course.path,
  }))
)