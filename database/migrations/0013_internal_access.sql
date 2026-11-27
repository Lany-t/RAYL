ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'moderator';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'founder';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'finance';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN telegram_first_name text, ADD COLUMN telegram_last_name text;
CREATE FUNCTION rayl_search_text(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT lower(translate(trim(regexp_replace(normalize(coalesce(value,''), NFKC),'[[:space:]]+',' ','g')),
 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ','абвгдеёжзийклмнопрстуфхцчшщъыьэюя'))
$$;
CREATE FUNCTION rayl_user_search(uuid,bigint,text,text,text,text,text,text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT public.rayl_search_text($1::text || chr(31) || $2::text || chr(31) || coalesce($3,'') || chr(31) ||
 coalesce($4,'') || chr(31) || coalesce($5,'') || chr(31) || coalesce($6,'') || chr(31) || coalesce($7,'') || chr(31) || coalesce($8,''))
$$;
CREATE FUNCTION rayl_trigrams(value text) RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT ARRAY(SELECT DISTINCT substr(value,i,3) FROM generate_series(1,length(value)-2) i)
$$;
CREATE INDEX users_internal_search ON users USING gin(rayl_trigrams(rayl_user_search(id,telegram_id,telegram_username,display_name,public_display_name,public_nickname,telegram_first_name,telegram_last_name)));
