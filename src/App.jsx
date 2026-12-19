import { Routes, Route, Link } from 'react-router-dom'
import Layout from './components/Layout.jsx'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import AdminRoute from './components/AdminRoute.jsx'
import TopicPage from './components/TopicPage.jsx'
import CourseOverview from './components/CourseOverview.jsx'
import { courses, allTopics } from './data/pages.js'
import { libraryKinds, kindOrder } from './data/library.js'

import Login from './pages/Login.jsx'
import Home from './pages/Home.jsx'
import MyFees from './pages/MyFees.jsx'
import Quiz from './pages/quiz/Quiz.jsx'
import Leaderboard from './pages/quiz/Leaderboard.jsx'
import LibraryPage from './pages/library/LibraryPage.jsx'
import ResumePage from './pages/placement/ResumePage.jsx'
import LinkedinPage from './pages/placement/LinkedinPage.jsx'
import AdminDashboard from './pages/admin/AdminDashboard.jsx'
import Students from './pages/admin/Students.jsx'
import StudentDetail from './pages/admin/StudentDetail.jsx'
import AddStudent from './pages/admin/AddStudent.jsx'
import Fees from './pages/admin/Fees.jsx'
import AdminTeam from './pages/admin/AdminTeam.jsx'
import LibraryManager from './pages/admin/LibraryManager.jsx'
import Reviews from './pages/admin/Reviews.jsx'
import Quizzes from './pages/admin/Quizzes.jsx'
import QuizEditor from './pages/admin/QuizEditor.jsx'
import ContentManager from './pages/admin/ContentManager.jsx'
import CoursesPage from './pages/admin/CoursesPage.jsx'
import CourseReport from './pages/admin/CourseReport.jsx'

const customTopicPaths = ['/campus-placement/resume', '/campus-placement/linkedin']

function NotFound() {
  return (
    <>
      <h1 className="page-title">Page not found</h1>
      <p className="page-sub">
        <Link to="/">Back to Home</Link>
      </p>
    </>
  )
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />

      <Route element={<ProtectedRoute />}>
        <Route element={<Layout />}>
          <Route path="/" element={<Home />} />

          {courses.map((course) => (
            <Route
              key={course.id}
              path={course.path}
              element={<CourseOverview key={course.id} courseId={course.id} />}
            />
          ))}

          {allTopics
            .filter((topic) => !customTopicPaths.includes(topic.path))
            .map((topic) => (
              <Route key={topic.path} path={topic.path} element={<TopicPage />} />
            ))}

          <Route path="/campus-placement/resume" element={<ResumePage />} />
          <Route path="/campus-placement/linkedin" element={<LinkedinPage />} />

          {kindOrder.map((kind) => (
            <Route
              key={kind}
              path={libraryKinds[kind].path}
              element={<LibraryPage key={kind} kind={kind} />}
            />
          ))}

          <Route path="/quiz" element={<Quiz />} />
          <Route path="/leaderboard" element={<Leaderboard />} />
          <Route path="/my-fees" element={<MyFees />} />

          <Route element={<AdminRoute />}>
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/admin/students" element={<Students />} />
            <Route path="/admin/students/new" element={<AddStudent />} />
            <Route path="/admin/students/:id" element={<StudentDetail />} />
            <Route path="/admin/fees" element={<Fees />} />
            <Route path="/admin/courses" element={<CoursesPage />} />
            <Route path="/admin/courses/:id" element={<CourseReport />} />
            <Route path="/admin/team" element={<AdminTeam />} />
            <Route path="/admin/library" element={<LibraryManager />} />
            <Route path="/admin/reviews" element={<Reviews />} />
            <Route path="/admin/quizzes" element={<Quizzes />} />
            <Route path="/admin/quizzes/:id" element={<QuizEditor />} />
            <Route path="/admin/content" element={<ContentManager />} />
          </Route>

          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  )
}

export default App