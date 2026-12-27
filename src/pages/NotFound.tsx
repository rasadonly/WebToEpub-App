import { Link, useLocation } from "react-router-dom";
import { useEffect } from "react";

const NotFound = () => {
  const location = useLocation();

  useEffect(() => {
    console.error(
      "404 Error: User attempted to access non-existent route:",
      location.pathname
    );
  }, [location.pathname]);

  return (
    <div className="min-h-[70vh] flex items-center justify-center bg-background px-4">
      <div className="text-center">
        <h1 className="font-display text-6xl font-extrabold text-primary mb-3">404</h1>
        <p className="text-muted-foreground mb-6">This page does not exist.</p>
        <Link to="/" className="inline-flex rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors">
          Go to the home page
        </Link>
      </div>
    </div>
  );
};

export default NotFound;
