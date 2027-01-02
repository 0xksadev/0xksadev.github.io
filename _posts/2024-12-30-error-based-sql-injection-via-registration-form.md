---
title: "Error-Based SQL Injection via Registration Form"
redirect_from:
  - /blog/error-based-sql-injection-registration-form/
excerpt: "One unvalidated field in a sign-up form leaked PostgreSQL errors. From the first single quote to enumerating databases and tables with sqlmap, and how to fix it."
categories:
  - bug-bounty
tags:
  - sqli
  - injection
  - pentesting
toc: true
toc_label: "On this page"
---

{% raw %}
<figure><img src="/assets/images/posts/ccaf7bbddd0b/01.jpg" alt="SQLI Process" loading="lazy"><figcaption>SQLI Process</figcaption></figure>

In this article, I’ll explain how I discovered an SQL Injection vulnerability in a registration form. Registration forms are used to create accounts, but if developers don’t secure the input fields, attackers can take advantage of them. For example, instead of entering normal data like a username or email, an attacker might inject special SQL commands to exploit the database.

## Overview

On the website **https://redacted.xyz.com/redacted/**, there is a registration feature that requires users to fill out several fields, one of which is **NPWPD (Local Taxpayer Identification Number)**. As shown in the image below, the NPWPD field is mandatory because it is used to verify the taxpayer’s identity before the registration process can proceed.

<figure><img src="/assets/images/posts/ccaf7bbddd0b/02.png" alt="Picture 1" loading="lazy"><figcaption>Picture 1</figcaption></figure>

## Scenario

In this scenario, an SQL Injection vulnerability was identified in the **registration form** of **https://redacted.xyz.com/redacted/**. When a user enters an NPWPD and submits the form, the data is sent through a **POST** request to the endpoint /redacted/redacted_check. The server then responds whether the NPWPD is valid or not. However, during testing, it was found that the input in this NPWPD field is not properly validated. As a result, this field can be exploited using SQL Injection payloads to manipulate the backend query.

## Step To Reproduce

1\. Try to input a valid or random value such as 1234567890 is entered in the NPWPD field, the server responds with a JSON message:

<figure><img src="/assets/images/posts/ccaf7bbddd0b/03.png" alt="Picture 2" loading="lazy"><figcaption>Picture 2</figcaption></figure>

2\. Try to input a single quote (')into the npwpd value, and it will return an SQL error response.

<figure><img src="/assets/images/posts/ccaf7bbddd0b/04.png" alt="Picture 3" loading="lazy"><figcaption>Picture 3</figcaption></figure>

3\. However, when I tried a payload like ‘+OR+’1'=’1 -- +-, the response displayed:

<figure><img src="/assets/images/posts/ccaf7bbddd0b/05.png" alt="Picture 4" loading="lazy"><figcaption>Picture 4</figcaption></figure>

4\. Then save the Burp post request.

<figure><img src="/assets/images/posts/ccaf7bbddd0b/06.png" alt="Picture 5" loading="lazy"><figcaption>Picture 5</figcaption></figure>

5\. Run Sqlmap tool for detected and retrive the sqli. And i got the response like “*POST parameter “NPWPD” appears to injectable*”

```bash
sqlmap -r redacted.txt -p npwpd --level=4 --batch --risk=3 --random-agent --threads=5 --tamper=between,space2comment,randomcase
```

<figure><img src="/assets/images/posts/ccaf7bbddd0b/07.png" alt="Picture 6" loading="lazy"><figcaption>Picture 6</figcaption></figure>

6\. Successful retrive the db name from system use *postgreSQL.*

<figure><img src="/assets/images/posts/ccaf7bbddd0b/08.png" alt="Picture 7" loading="lazy"><figcaption>Picture 7</figcaption></figure>

8\. Then I try again to run with add flag *-dbs* in sqlmap. There are 3 databases successfully retrieved by SQLmap.

```bash
sqlmap -r redacted.txt -p npwpd --level=4 --batch --risk=3 --random-agent --threads=5 --tamper=between,space2comment,randomcase --dbs
```

<figure><img src="/assets/images/posts/ccaf7bbddd0b/09.png" alt="Picture 8" loading="lazy"><figcaption>Picture 8</figcaption></figure>

9\. Attempting to dump tables to determine the number of tables in the database and successfully retrieved 34 tables.

<figure><img src="/assets/images/posts/ccaf7bbddd0b/10.png" alt="Picture 9" loading="lazy"><figcaption>Picture 9</figcaption></figure>

## Impact

- **Unauthorized Access to Sensitive Data**
   Attackers can retrieve sensitive information such as user credentials, personal data, and financial records stored in the database. In this case, accessing 34 tables indicates a wealth of potentially critical data at risk.
- **Exposure of System Architecture**
   By identifying the database type and structure (e.g., tables and schemas), attackers gain insights into the system’s architecture, making it easier to exploit other vulnerabilities.

## Mitigation

1\. **Use Prepared Statements (Parameterized Queries):** The most effective way to prevent this issue is to switch to prepared statements, which automatically handle user input and prevent malicious characters like single quotes from being treated as SQL syntax. For example:

```php
$stmt = $pdo->prepare('SELECT * FROM redaacted WHERE redacted_npwpd = :npwpd AND redacted_status != :status');
$stmt->execute(['npwpd' => $userInput, 'status' => '3']);
```

2\. **Input Validation and Sanitization:** Before passing the user input to the database query, ensure that it’s properly validated and sanitized. Specifically, for fields like redacted_npwpd, you should validate that the input is numeric and of the correct length. This reduces the risk of invalid or malicious input being used in SQL queries.

```php
if (preg_match('/^\d{10}$/', $userInput)) {
    // Input is a valid 10-digit NPWPD
} else {
    // Reject or sanitize input
    die('Invalid input');
}
```

3\. **Escaping User Input (Fallback, but less recommended):** If you’re unable to use prepared statements for some reason, at least escape the user input properly using database-specific functions. For example, in MySQLi, you can escape the input like so:

```php
$userInput = mysqli_real_escape_string($conn, $_POST['redacted_npwpd']);
$query = "SELECT * FROM redacted WHERE redacted_npwpd = '$userInput' AND redacted_status != '3'";
```

**4. Error Handling:** The error message showing SQL details should be hidden in production. Log the error internally and show a simple message to the user to prevent attackers from learning about the database

```php
try {
    $stmt->execute();
} catch (Exception $e) {
    // Log the error (don't reveal details to users)
    error_log($e->getMessage());
    die('An error occurred. Please try again later.');
}
```

## Conclusion

SQL Injection remains one of the most serious threats to web application security. Despite the availability of security tools, the responsibility of securing an application ultimately lies with developers. Without proper precautions, attackers can exploit vulnerabilities in the code, leading to severe consequences such as data breaches or system compromise. To effectively prevent SQL Injection, developers should focus on secure coding practices such as using **prepared statements** (parameterized queries), validating and sanitizing user inputs, and ensuring secure error handling. These measures reduce the risk of vulnerabilities being exploited.

<figure><img src="/assets/images/posts/ccaf7bbddd0b/11.png" alt="" loading="lazy"></figure>

While tools like **Web Application Firewalls (WAFs)**, such as Cloudflare, can provide an additional layer of defense, they should not be relied upon alone. WAFs might not detect every SQL injection attempt, especially in parameters not explicitly protected. Therefore, combining these tools with secure coding practices and continuous security testing is crucial.
{% endraw %}
