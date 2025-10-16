// test-medical.js
// Quick test caller for /api/claude

async function runTests() {
  const queries = [
    "What are symptoms of dehydration?",
    "How to treat a headache?",
    "What’s normal blood pressure?",
    "What is a tree?",
    "Explain a migraine briefly."
  ];

  for (const query of queries) {
    console.log(`\n🧪 Query: ${query}`);
    try {
      const response = await fetch("http://localhost:3000/api/claude", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: query }),
      });
      const data = await response.json();
      console.log("🤖 Response:", data.answer);
    } catch (err) {
      console.error("❌ Error:", err.message);
    }
  }
}
runTests();