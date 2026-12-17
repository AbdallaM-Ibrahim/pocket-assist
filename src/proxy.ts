import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeReturnPath } from "@/domain/notifications";

const PUBLIC_PATHS = ["/sign-in", "/offline"];

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (
    pathname === "/sw.js" ||
    pathname === "/manifest.webmanifest" ||
    PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
  ) {
    return NextResponse.next();
  }

  const returnPath = sanitizeReturnPath(`${pathname}${search}`);

  const sessionCookie = getSessionCookie(request);
  if (!sessionCookie) {
    const signInUrl = new URL("/sign-in", request.url);
    if (returnPath) {
      signInUrl.searchParams.set("next", returnPath);
    }
    return NextResponse.redirect(signInUrl);
  }

  // Forward validated return path so AuthenticatedAppLayout can preserve it
  // if the session cookie turns out to be expired/invalid.
  if (returnPath) {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-return-path", returnPath);
    return NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
