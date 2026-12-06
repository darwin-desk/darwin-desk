import { redirect } from "next/navigation";

// The story moved to the home page; old links keep working.
export default function StoryRedirect() {
  redirect("/");
}
