\getenv app_password RAYL_DB_PASSWORD
SET log_min_error_statement = 'panic';
CREATE ROLE rayl LOGIN PASSWORD :'app_password';
ALTER DATABASE rayl OWNER TO rayl;
