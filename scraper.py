import sys
import requests
import html
import json
import random

def main():
    if len(sys.argv) < 4:
        print(json.dumps({"error": "Missing args"}))
        return

    origin = sys.argv[1]
    dest = sys.argv[2]
    date = sys.argv[3] # Expected format: "May 18, 2026"

    # URL format expects "%20" for spaces, e.g. "May%2018,%202026"
    date = date.replace(" ", "%20")

    user_agents = [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
    ]

    url = f"https://booking.flyfrontier.com/Flight/InternalSelect?o1={origin}&d1={dest}&dd1={date}&ADT=1&mon=true&promo="
    
    session = requests.Session()
    response = session.get(url, headers={"User-Agent": random.choice(user_agents)})

    if response.status_code != 200:
        print(json.dumps({"error": f"HTTP {response.status_code}"}))
        return

    html_content = response.text
    if "journeys" not in html_content:
        print(json.dumps({"flights": []}))
        return

    # Extract JSON
    try:
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html_content, "html.parser")
        scripts = soup.find_all("script", type="text/javascript")
        for script in scripts:
            if script.string and "journeys" in script.string:
                s = html.unescape(script.string)
                start = s.find('{')
                end = s.rfind('}') + 1
                if start != -1 and end != -1:
                    json_str = s[start:end]
                    data = json.loads(json_str)
                    print(json.dumps(data))
                    return
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        return

    print(json.dumps({"flights": []}))

if __name__ == "__main__":
    main()
