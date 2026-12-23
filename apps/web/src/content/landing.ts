import founderOnStage from "@/assets/landing/founder-on-stage.webp";
import founderSpeaking from "@/assets/landing/founder-speaking.webp";
import roomGroupActivity from "@/assets/landing/room-group-activity.webp";
import roomSession from "@/assets/landing/room-session.webp";
import roomSmartBoard from "@/assets/landing/room-smart-board.webp";

/**
 * Everything the public landing page says and shows, in one place.
 *
 * Two kinds of content live here:
 *
 * 1. Copy that describes what WINGZHub (this learning platform) is and does.
 *    Keep it true: no durations, prices, batch sizes or results.
 *
 * 2. The academy's own published material: its taglines, method, founder,
 *    placed students, student feedback, photographs and contact details.
 *    All of it is taken, as published, from https://www.wingzacademy.online/
 *    (captured 24 December 2026) and from the founder's public Instagram
 *    profile. Do not reword a student's feedback, add a figure the academy
 *    has not published, or write words in the founder's voice.
 *
 * Every block of the second kind is optional: an empty list or a missing
 * field hides its section, and the page still looks complete.
 *
 * Never put anything here that is not public: this file is sent to every
 * visitor. Pictures are local files (the Content Security Policy allows no
 * other origin); keep them small.
 */

export interface LandingCourse {
  /** Matches the course's address name in the catalog. */
  slug: string;
  name: string;
  /** What the course builds, in one sentence. */
  builds: string;
  /** Topic names from the catalog. */
  topics: string[];
}

export interface LandingFeature {
  key: "lessons" | "quizzes" | "counselling" | "reviews" | "companies" | "ai_practice";
  title: string;
  body: string;
}

export interface LandingStep {
  title: string;
  body: string;
}

/** A picture kept in `src/assets/landing`, imported so its size is known. */
export interface LandingPhoto {
  src: string;
  width: number;
  height: number;
  alt: string;
  /** A few words shown under the picture. */
  caption?: string;
}

export interface LandingFounder {
  name?: string;
  /** For example "Founder, WINGZ Academy". */
  role?: string;
  /** The picture in the hero. */
  heroPhoto?: LandingPhoto;
  /** The picture in the founder section. */
  photo?: LandingPhoto;
  /** Short published facts: education, experience, what she does. */
  credentials?: { label: string; detail?: string }[];
  /** The published description of her, in the third person. */
  about?: string;
  /** Her own published line. */
  motto?: string;
  /** What she coaches, as she lists it. */
  focus?: string[];
  instagram?: string;
}

export interface LandingMethod {
  /** The academy's tagline for how it works. */
  title: string;
  paragraphs: string[];
  principles: string[];
}

export interface LandingPlacement {
  name: string;
  /** Company names, as the academy lists them. */
  companies: string;
}

export interface LandingFeedback {
  /** The student's words exactly as published; an ellipsis marks a trim. */
  quote: string;
  name: string;
  /** The program they named, when they named one. */
  program?: string;
  /** For example "Placed at Collabera", as published. */
  placed?: string;
}

export interface LandingStat {
  /** The figure as shown, e.g. "13". Must be published by the academy. */
  value: string;
  label: string;
}

export interface LandingContact {
  /** With country code, e.g. "+91 98765 43210". */
  phone?: string;
  /** A wa.me address. */
  whatsapp?: string;
  email?: string;
  address?: string;
}

export interface LandingContent {
  hero: {
    eyebrow: string;
    /** Two short lines; the second is set in italic. */
    headline: [string, string];
    lead: string;
    /** Labels for the points on the flight path in the illustration. */
    waypoints: [string, string, string];
  };
  courses: { title: string; lead: string; note: string; items: LandingCourse[] };
  inside: { title: string; lead: string; items: LandingFeature[] };
  steps: { title: string; items: LandingStep[] };
  closing: { eyebrow?: string; title: string; body: string };

  // ---- The academy's published material. Empty means "do not show". ----
  academy: { name: string; site?: string; tagline?: string; siteNote?: string };
  method?: LandingMethod;
  founder: LandingFounder;
  room: { title: string; lead: string; photos: LandingPhoto[] };
  placements: { title: string; lead: string; items: LandingPlacement[] };
  feedback: {
    title: string;
    /** Shown only together with `responses`: "5.0 from 3 responses". */
    rating?: string;
    responses?: number;
    items: LandingFeedback[];
  };
  stats: LandingStat[];
  contact: LandingContact;
}

export const landing: LandingContent = {
  hero: {
    eyebrow: "WINGZ Academy",
    // The academy's own line for its learners.
    headline: ["Find your voice.", "Expand your possibilities."],
    lead: "WINGZHub is the students' learning platform of WINGZ Academy: spoken English, communication and placement preparation. Learn at your own pace, practise every week, and ask a trainer when you are stuck.",
    waypoints: ["Speak up", "Prepare", "Take off"],
  },

  courses: {
    title: "What you can learn",
    lead: "Five courses with one aim: to help you say what you mean, clearly and without fear.",
    note: "Topics come at three levels: basic, intermediate and advanced. Start where you are.",
    items: [
      {
        slug: "spoken-english",
        name: "Spoken English",
        builds: "Build strong grammar and speak English with confidence.",
        topics: ["Tenses", "Prepositions", "Pronouns", "Conjunctions", "Modals"],
      },
      {
        slug: "communication",
        name: "Communication",
        builds: "Think on your feet in extempore and group discussions.",
        topics: ["Extempore", "GD topics", "GD knowledge bank", "Notes and guidelines", "Tips"],
      },
      {
        slug: "verbal-ability",
        name: "Verbal Ability",
        builds: "Grow your vocabulary and get comfortable with verbal ability questions.",
        topics: [
          "Vocabulary",
          "Para jumbles",
          "Para summary",
          "Reading comprehension",
          "Idioms and phrases",
          "Spotting errors",
        ],
      },
      {
        slug: "campus-placement",
        name: "Campus Placement",
        builds: "Prepare for interviews, and build a resume and LinkedIn profile for placements.",
        topics: [
          "Interview questions",
          "HR round",
          "Managerial round",
          "Technical round",
          "Resume",
          "LinkedIn",
        ],
      },
      {
        slug: "ielts-preparation",
        name: "IELTS Preparation",
        builds: "Prepare for all four IELTS modules with practice and strategies.",
        topics: [
          "Listening",
          "Reading",
          "Writing Task 1",
          "Writing Task 2",
          "Speaking",
          "Vocabulary",
        ],
      },
    ],
  },

  inside: {
    title: "What is inside",
    lead: "One place for the lessons, the practice and the people who help you.",
    items: [
      {
        key: "lessons",
        title: "Lessons you can come back to",
        body: "Notes, files and videos, arranged topic by topic. Mark a lesson complete and carry on from where you stopped.",
      },
      {
        key: "quizzes",
        title: "Quizzes with a weekly leaderboard",
        body: "Timed quizzes show you what has stayed with you. The leaderboard shows where you stand this week.",
      },
      {
        key: "counselling",
        title: "One-to-one counselling",
        body: "Book a session with a trainer when you want to talk something through, at a time that suits you both.",
      },
      {
        key: "reviews",
        title: "Resume and LinkedIn review",
        body: "Send your resume or your LinkedIn profile. A trainer reads it and writes back with what to change.",
      },
      {
        key: "companies",
        title: "Company-wise placement preparation",
        body: "See how a company hires, round by round, with a question bank of questions reported by candidates.",
      },
      {
        key: "ai_practice",
        title: "AI mock interview and extempore practice",
        body: "Practise answering out loud as often as you like, and get feedback to work on. It is practice, not a promise of results.",
      },
    ],
  },

  steps: {
    title: "How it works",
    items: [
      {
        title: "Create a free account",
        body: "It takes a minute. The reading library opens straight away.",
      },
      {
        title: "Get enrolled by the academy",
        body: "When WINGZ Academy enrols you in a course, its lessons, quizzes and reviews open for you.",
      },
      {
        title: "Practise a little, often",
        body: "A lesson today, a quiz this week, a question for your trainer. Small steps add up.",
      },
    ],
  },

  closing: {
    eyebrow: "Your Transformation, Our Responsibility.",
    title: "Ready when you are",
    body: "Sign in to carry on, or create a free account and have a look around.",
  },

  // ------------------------------------------------------------------
  // The academy's published material (see the note at the top).
  // ------------------------------------------------------------------
  academy: {
    name: "WINGZ Academy",
    site: "https://www.wingzacademy.online/",
    tagline: "Human Skills. Real-World Impact.",
    siteNote: "For colleges, organisations and programme enquiries",
  },

  method: {
    title: "Beyond Training. Towards Transformation.",
    paragraphs: [
      "WINGZ Academy is a communication and professional development consultancy helping educational institutions, organizations, and individuals strengthen the human capabilities that matter in a changing world.",
      "We focus on practical application rather than theory alone, using role plays, workplace simulations, group discussions, presentations, case studies, coaching, peer learning and individual feedback.",
    ],
    principles: [
      "Experience before explanation",
      "Practice before performance",
      "Feedback that creates improvement",
      "Real-world simulations",
      "Reflection and self-awareness",
      "Measurable learning outcomes",
    ],
  },

  founder: {
    name: "Mukta Dengra",
    role: "Founder, WINGZ Academy",
    heroPhoto: {
      src: founderOnStage.src,
      width: founderOnStage.width,
      height: founderOnStage.height,
      alt: "Mukta Dengra, founder of WINGZ Academy, smiling as she speaks with a microphone at a lectern",
    },
    photo: {
      src: founderSpeaking.src,
      width: founderSpeaking.width,
      height: founderSpeaking.height,
      alt: "Mukta Dengra speaking at a lectern with a microphone in a wood-panelled room",
    },
    credentials: [
      { label: "IIM Indore", detail: "Leadership and Change Management" },
      { label: "13 years of experience" },
      { label: "Campus and corporate soft skills coach" },
    ],
    about:
      "A practitioner of communication and employability training who believes capability is built through practice, feedback and reflection, not lectures alone.",
    motto: "Speak. Lead. Succeed.",
    focus: ["Personality development", "Communication skills", "Placement preparation"],
    instagram: "https://www.instagram.com/mukta_dengra/",
  },

  room: {
    title: "In the room",
    lead: "Moments from WINGZ workshops, classroom sessions and group activities.",
    photos: [
      {
        src: roomGroupActivity.src,
        width: roomGroupActivity.width,
        height: roomGroupActivity.height,
        alt: "Trainer guiding a group activity with students in a classroom",
        caption: "Interactive group activity",
      },
      {
        src: roomSmartBoard.src,
        width: roomSmartBoard.width,
        height: roomSmartBoard.height,
        alt: "Trainer presenting at a smart board to a small group seated at tables",
        caption: "Training session with a smart board",
      },
      {
        src: roomSession.src,
        width: roomSession.width,
        height: roomSession.height,
        alt: "Facilitator leading a session for a seated audience",
        caption: "Facilitating a session",
      },
    ],
  },

  placements: {
    title: "Placed students",
    lead: "Some of the students of WINGZ Academy, and where they were placed.",
    items: [
      { name: "Yashi Dubey", companies: "Jio" },
      { name: "Pratishtha Nayak", companies: "TCS · Jaro Education" },
      { name: "Swati Nema", companies: "Nagarro" },
      { name: "Ninad Vajpayee", companies: "Reliance Jio" },
      { name: "Riya Jain", companies: "Sankey Solutions" },
      { name: "Raghav Sharma", companies: "Cisco" },
      { name: "Akash Manglani", companies: "TCS" },
      { name: "Jayant Dawani", companies: "Cisco" },
      { name: "Hrishab", companies: "Nagarro · TCS" },
      { name: "Shreya Gupta", companies: "TCS · Hexaware" },
      { name: "Vishal Agrahari", companies: "Hexaware" },
      { name: "Shreya Gupta", companies: "Cisco" },
      { name: "Vartika Sharma", companies: "Cisco" },
      { name: "Gourav Jain", companies: "Infosys" },
      { name: "Yash Raj Mishra", companies: "Wipro" },
      { name: "Shubham Shrivastava", companies: "Tech Mahindra" },
      { name: "Shilpa Ahuja", companies: "Infosys · DXC Technology" },
      { name: "Shreya Gupta", companies: "Capgemini" },
      { name: "Shivani Chouksey", companies: "IBM · Collabera" },
      { name: "Shreya Agrawal", companies: "Wipro · Jio · Infosys · Hexaware" },
    ],
  },

  feedback: {
    title: "What our students say",
    rating: "5.0",
    responses: 3,
    items: [
      {
        quote:
          "I have been attending this coaching for the past 6–7 months, and I can genuinely say that I have improved a lot in my speaking and communication skills. One thing I appreciate the most about Ma'am is that she never makes anyone feel insecure or ashamed of not knowing how to communicate properly or speak in front of a large audience. …",
        name: "Riya Kumari",
      },
      {
        quote:
          "I had a wonderful experience learning from Mukta Ma’am. Her guidance and support played a significant role in helping me crack my campus placement. The sessions, group discussions, and valuable insights she shared helped me improve my communication, confidence, and overall personality. I am truly grateful for her constant encouragement and the knowledge she imparted. Thank you, Mukta Ma’am, for being such an amazing mentor!",
        name: "Vanshika Awasthy",
        program: "Campus placement training",
        placed: "Placed at Collabera",
      },
      {
        quote: "wonderful experience",
        name: "Richa",
        program: "Campus placement training",
        placed: "Placed at tcs, collabera",
      },
    ],
  },

  // No figure is shown here unless the academy publishes it.
  stats: [],

  contact: {
    phone: "+91 7987819240",
    whatsapp: "https://wa.me/917987819240",
    address:
      "3rd Floor, Above Indian Bank, in front of Tata Croma showroom, Ekta Chowk, Vijay Nagar, Jabalpur",
  },
};
