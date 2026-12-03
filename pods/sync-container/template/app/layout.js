import "./globals.css";

export const metadata = {
  title: "Kodr App",
  description: "Generated with Kodr",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
