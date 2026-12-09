-- Runs once, when the data volume is empty. Two databases on one server, each with a login of
-- its own: the API's, and the demo shop's (a merchant keeps its own records). Neither login is
-- a superuser, and neither can connect to the other's database. The passwords come from
-- compose.yml's environment, so they are never written in a file here.
\getenv api_password BIRRRAIL_DB_PASSWORD
\getenv shop_password DEMO_SHOP_DB_PASSWORD

CREATE ROLE birrrail LOGIN PASSWORD :'api_password';
CREATE DATABASE payments OWNER birrrail;
REVOKE ALL ON DATABASE payments FROM PUBLIC;

CREATE ROLE demo_shop LOGIN PASSWORD :'shop_password';
CREATE DATABASE demo_shop OWNER demo_shop;
REVOKE ALL ON DATABASE demo_shop FROM PUBLIC;
